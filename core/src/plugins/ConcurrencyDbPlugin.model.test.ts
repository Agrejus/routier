import { describe, expect, it } from '@jest/globals';
import fc from 'fast-check';
import { BulkPersistChanges, MemoryDataCollection, SchemaCollection } from '../collections';
import { OptimisticConcurrencyError } from '../errors';
import { PluginEventCallbackResult, PluginEventResult } from '../results';
import { CompiledSchema, InferType, s } from '../schema';
import { ConcurrencyDbPlugin } from './ConcurrencyDbPlugin';
import { EphemeralDataPlugin } from './EphemeralDataPlugin';
import { Query, QueryOptionsCollection } from './query';
import { DbPluginEvent } from './types';

const accounts = s.define('concurrency_model_accounts', {
    id: s.string().key(),
    balance: s.number(),
}).compile();

type AccountsDefinition = typeof accounts extends CompiledSchema<infer T> ? T : never;

type Account = InferType<typeof accounts>;

type StoredAccount = Account & { readonly version: number };

type StoredRow = Account & { readonly token: string };

type SaveOutcome = { readonly kind: 'saved' } | { readonly kind: 'conflict'; readonly conflicts: string[] };

const schemas = new SchemaCollection();
schemas.set(accounts.id, accounts);

const byId = (left: Account, right: Account) => left.id.localeCompare(right.id);

class SharedMemoryPlugin extends EphemeralDataPlugin {
    private readonly collections = new Map<CompiledSchema<{}>['id'], MemoryDataCollection>();

    constructor() {
        super('concurrency-model-db');
    }

    protected resolveCollection<TEntity extends {}>(schema: CompiledSchema<TEntity>): MemoryDataCollection {
        const found = this.collections.get(schema.id);

        if (found != null) {
            return found;
        }

        const created = new MemoryDataCollection(schema);
        this.collections.set(schema.id, created);

        return created;
    }

    stored(): StoredRow[] {
        const rows: StoredRow[] = [];

        for (const record of this.resolveCollection(accounts).values()) {
            const { id, balance } = record;
            const token = record[ConcurrencyDbPlugin.VERSION_COLUMN];

            if (typeof id === 'string' && typeof balance === 'number' && typeof token === 'string') {
                rows.push({ id, balance, token });
            }
        }

        return rows.sort(byId);
    }

    destroy(event: DbPluginEvent, done: PluginEventCallbackResult<never>): void {
        done(PluginEventResult.success(event.id));
    }
}

const persist = (plugin: ConcurrencyDbPlugin, changes: BulkPersistChanges) => new Promise<SaveOutcome>((resolve, reject) => {
    plugin.bulkPersist({ id: 'persist', operation: changes, schemas, source: 'model', action: 'persist' }, result => {
        if (result.ok !== 'error') {
            resolve({ kind: 'saved' });
            return;
        }

        if (OptimisticConcurrencyError.is(result.error)) {
            resolve({ kind: 'conflict', conflicts: result.error.conflicts.map(String) });
            return;
        }

        reject(result.error);
    });
});

class Client {
    readonly pending = new Map<string, number>();

    constructor(private readonly plugin: ConcurrencyDbPlugin) { }

    read(): Promise<Account[]> {
        const operation = new Query<AccountsDefinition, Account[]>(new QueryOptionsCollection<Account[]>(), accounts);

        return new Promise((resolve, reject) => {
            this.plugin.query({ id: 'read', operation, schemas, source: 'model', action: 'query', explain: false, executedQueries: [] }, result => {
                if (result.ok === 'error') {
                    reject(result.error);
                    return;
                }

                resolve([...result.data.value].sort(byId));
            });
        });
    }

    add(rows: readonly Account[]): Promise<SaveOutcome> {
        const changes = new BulkPersistChanges();
        changes.resolve<AccountsDefinition>(accounts.id).adds.push(...rows.map(row => ({ ...row })));

        return persist(this.plugin, changes);
    }

    remove(id: string): Promise<SaveOutcome> {
        const changes = new BulkPersistChanges();
        changes.resolve<AccountsDefinition>(accounts.id).removes.push({ id, balance: 0 });

        return persist(this.plugin, changes);
    }

    async save(): Promise<SaveOutcome> {
        const changes = new BulkPersistChanges();
        const updates = changes.resolve<AccountsDefinition>(accounts.id).updates;

        for (const [id, balance] of this.pending) {
            updates.push({ entity: { id, balance }, delta: { balance }, changeType: 'propertiesChanged' });
        }

        const outcome = await persist(this.plugin, changes);

        if (outcome.kind === 'saved') {
            this.pending.clear();
        }

        return outcome;
    }
}

const clientsOver = (backend: SharedMemoryPlugin): readonly [Client, Client, Client] => [
    new Client(new ConcurrencyDbPlugin(backend)),
    new Client(new ConcurrencyDbPlugin(backend)),
    new Client(new ConcurrencyDbPlugin(backend)),
];

const ROW_IDS = ['a', 'b', 'c'] as const;

type Side = 0 | 1;

type ClientModel = {
    readonly observed: Map<string, number>;
    readonly known: Set<string>;
    readonly pending: Map<string, number>;
};

class ConcurrencyModel {
    readonly rows: Map<string, StoredAccount>;
    readonly clients: readonly [ClientModel, ClientModel];

    constructor(seed: readonly Account[]) {
        this.rows = new Map(seed.map(row => [row.id, { ...row, version: 1 }]));
        this.clients = [
            { observed: new Map(seed.map(row => [row.id, 1])), known: new Set(ROW_IDS), pending: new Map() },
            { observed: new Map(), known: new Set(), pending: new Map() },
        ];
    }
}

type TokenAtVersion = { readonly version: number; readonly token: string };

type ConcurrencySystem = {
    readonly backend: SharedMemoryPlugin;
    readonly clients: readonly [Client, Client];
    readonly tokens: Map<string, TokenAtVersion>;
    readonly seenTokens: Set<string>;
};

type ConcurrencyCommand = fc.AsyncCommand<ConcurrencyModel, ConcurrencySystem>;

const pickId = (known: ReadonlySet<string>, pick: number): string => {
    const ids = [...known].sort();
    const id = ids[pick % ids.length];

    if (id == null) {
        throw new Error('No known row to update; the command check should have prevented this run');
    }

    return id;
};

const expectBackendMatches = (model: ConcurrencyModel, system: ConcurrencySystem) => {
    const stored = system.backend.stored();

    expect(stored.map(({ id, balance }) => ({ id, balance }))).toEqual([...model.rows.values()].sort(byId).map(({ id, balance }) => ({ id, balance })));

    for (const row of stored) {
        const version = model.rows.get(row.id)?.version ?? 0;
        const known = system.tokens.get(row.id);

        if (known?.version === version) {
            expect(row.token).toBe(known.token);
            continue;
        }

        expect(system.seenTokens.has(row.token)).toBe(false);
        system.seenTokens.add(row.token);
        system.tokens.set(row.id, { version, token: row.token });
    }
};

class ReadCommand implements ConcurrencyCommand {
    constructor(private readonly side: Side) { }

    check(): boolean {
        return true;
    }

    async run(model: ConcurrencyModel, system: ConcurrencySystem): Promise<void> {
        const rows = await system.clients[this.side].read();
        const client = model.clients[this.side];

        expect(rows).toEqual([...model.rows.values()].sort(byId).map(({ id, balance }) => ({ id, balance })));

        for (const row of model.rows.values()) {
            client.observed.set(row.id, row.version);
            client.known.add(row.id);
        }

        expectBackendMatches(model, system);
    }

    toString(): string {
        return `read(${this.side})`;
    }
}

class UpdateCommand implements ConcurrencyCommand {
    constructor(private readonly side: Side, private readonly pick: number, private readonly balance: number) { }

    check(model: Readonly<ConcurrencyModel>): boolean {
        return model.clients[this.side].known.size > 0;
    }

    async run(model: ConcurrencyModel, system: ConcurrencySystem): Promise<void> {
        const id = pickId(model.clients[this.side].known, this.pick);

        system.clients[this.side].pending.set(id, this.balance);
        model.clients[this.side].pending.set(id, this.balance);

        expect(system.clients[this.side].pending).toEqual(model.clients[this.side].pending);
        expectBackendMatches(model, system);
    }

    toString(): string {
        return `update(${this.side}, #${this.pick}, ${this.balance})`;
    }
}

class SaveCommand implements ConcurrencyCommand {
    constructor(private readonly side: Side) { }

    check(model: Readonly<ConcurrencyModel>): boolean {
        const client = model.clients[this.side];

        return client.pending.size > 0 && [...client.pending.keys()].every(id => client.observed.has(id));
    }

    async run(model: ConcurrencyModel, system: ConcurrencySystem): Promise<void> {
        const client = model.clients[this.side];
        const stale = [...client.pending.keys()].filter(id => client.observed.get(id) !== model.rows.get(id)?.version);

        const outcome = await system.clients[this.side].save();

        if (stale.length > 0) {
            expect(outcome).toEqual({ kind: 'conflict', conflicts: stale });
            stale.forEach(id => client.observed.delete(id));
        } else {
            expect(outcome).toEqual({ kind: 'saved' });
            applySaved(model, client);
        }

        expectBackendMatches(model, system);
    }

    toString(): string {
        return `save(${this.side})`;
    }
}

const applySaved = (model: ConcurrencyModel, client: ClientModel) => {
    for (const [id, balance] of client.pending) {
        const version = (model.rows.get(id)?.version ?? 0) + 1;
        model.rows.set(id, { id, balance, version });
        client.observed.set(id, version);
    }

    client.pending.clear();
};

const sideArbitrary = fc.constantFrom<Side>(0, 1);

const balanceArbitrary = fc.integer({ min: 0, max: 1000 });

const concurrencyCommands: fc.Arbitrary<ConcurrencyCommand>[] = [
    sideArbitrary.map(side => new ReadCommand(side)),
    fc.tuple(sideArbitrary, fc.nat(), balanceArbitrary).map(([side, pick, balance]) => new UpdateCommand(side, pick, balance)),
    sideArbitrary.map(side => new SaveCommand(side)),
];

const seedArbitrary = fc.tuple(balanceArbitrary, balanceArbitrary, balanceArbitrary)
    .map(([a, b, c]): Account[] => [{ id: 'a', balance: a }, { id: 'b', balance: b }, { id: 'c', balance: c }]);

describe('ConcurrencyDbPlugin model', () => {
    it('rejects every save based on a stale read, and the backend holds exactly the accepted writes', async () => {
        await fc.assert(fc.asyncProperty(seedArbitrary, fc.commands(concurrencyCommands, { maxCommands: 40, size: 'max' }), async (seed, commands) => {
            const backend = new SharedMemoryPlugin();
            const [first, second] = clientsOver(backend);

            await expect(first.add(seed)).resolves.toEqual({ kind: 'saved' });
            const real: ConcurrencySystem = { backend, clients: [first, second], tokens: new Map(), seenTokens: new Set() };

            await fc.asyncModelRun(() => ({ model: new ConcurrencyModel(seed), real }), commands);
        }));
    }, (fc.readConfigureGlobal().numRuns ?? 100) * 1_000);
});

describe('defect #81: a version token that comes back would accept a stale save', () => {
    const seeded = async () => {
        const backend = new SharedMemoryPlugin();
        const clients = clientsOver(backend);
        await clients[0].add([{ id: 'a', balance: 100 }]);
        await Promise.all(clients.map(client => client.read()));
        return { backend, clients };
    };

    it('rejects a save read before the row was removed and added again', async () => {
        const { clients: [writer, stale] } = await seeded();
        await writer.remove('a');
        await writer.add([{ id: 'a', balance: 5 }]);

        stale.pending.set('a', 999);

        await expect(stale.save()).resolves.toEqual({ kind: 'conflict', conflicts: ['a'] });
    });

    it('rejects a save read before two later writes, one of them a retry without a re-read', async () => {
        const { clients: [stale, winner, retrier] } = await seeded();
        winner.pending.set('a', 200);
        await winner.save();
        retrier.pending.set('a', 300);
        await expect(retrier.save()).resolves.toEqual({ kind: 'conflict', conflicts: ['a'] });
        await retrier.save();

        stale.pending.set('a', 999);

        await expect(stale.save()).resolves.toEqual({ kind: 'conflict', conflicts: ['a'] });
    });
});
