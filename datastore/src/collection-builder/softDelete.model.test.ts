import { describe, expect, it } from '@jest/globals';
import fc from 'fast-check';
import { uuidv4 } from '@routier/core';
import { InferType, s } from '@routier/core/schema';
import { MemoryPlugin } from '@routier/memory-plugin';
import { configuredRuns, MODEL_ID_COUNT, pickCandidate, required } from '@routier/test-utils/arbitraries/changeOps';
import { DataStore } from '../DataStore';

const rowSchema = s.define('soft_model_rows', {
    _id: s.string().key(),
    name: s.string(),
    deletedAt: s.date().nullable().default(() => null),
}).compile();

const historySchema = s.define('soft_model_history', {
    _id: s.string().key().identity(),
    rowId: s.string(),
    operation: s.string(),
    fields: s.string(),
}).compile();

type Row = InferType<typeof rowSchema>;

class AuditedStore extends DataStore {
    history = this.collection(historySchema).proxy().create();

    rows = this.collection(rowSchema)
        .softDelete(x => x.deletedAt)
        .audit(historySchema)
        .derive((changes, emit) => emit(changes.map(change => ({
            rowId: String(change.id),
            operation: change.operation,
            fields: Object.keys(change.delta ?? {}).sort().join(','),
        }))))
        .proxy()
        .create();
}

class UnscopedStore extends DataStore {
    history = this.collection(historySchema).proxy().create();
    rows = this.collection(rowSchema).proxy().create();
}

type SoftRow = { readonly _id: string; readonly name: string; readonly deleted: boolean };

class SoftDeleteModel {
    readonly committed = new Map<string, SoftRow>();
    readonly local = new Map<string, SoftRow>();
    readonly adds = new Map<string, SoftRow>();
    readonly audit: string[] = [];

    visible(): string[] {
        return [...this.committed.values()].filter(row => row.deleted === false).map(row => row._id).sort();
    }

    editable(): string[] {
        return this.visible().filter(id => this.local.get(id)?.deleted !== true);
    }

    deleted(): string[] {
        return [...this.committed.values()].filter(row => row.deleted).map(row => row._id).sort();
    }

    current(id: string): SoftRow {
        return required(this.local.get(id) ?? this.committed.get(id), `row ${id}`);
    }

    commit(): void {
        for (const row of this.adds.values()) {
            this.audit.push(`${row._id}|add|`);
            this.committed.set(row._id, row);
        }

        for (const row of this.local.values()) {
            const before = required(this.committed.get(row._id), `row ${row._id}`);
            const fields = [before.deleted === row.deleted ? '' : 'deletedAt', before.name === row.name ? '' : 'name'].filter(field => field !== '');

            if (fields.length > 0) {
                this.audit.push(`${row._id}|update|${fields.join(',')}`);
            }

            this.committed.set(row._id, row);
        }

        this.adds.clear();
        this.local.clear();
    }
}

class SoftDeleteSystem {
    readonly scoped: AuditedStore;
    readonly unscoped: UnscopedStore;
    private readonly handles = new Map<string, Row>();

    constructor() {
        const database = `soft-model-${uuidv4()}`;
        this.scoped = new AuditedStore(new MemoryPlugin(database));
        this.unscoped = new UnscopedStore(new MemoryPlugin(database));
    }

    async add(id: string, name: string): Promise<void> {
        for (const added of await this.scoped.rows.addAsync({ _id: id, name })) {
            this.handles.set(added._id, added);
        }
    }

    async rename(id: string, name: string): Promise<void> {
        (await this.handleOf(id)).name = name;
    }

    async remove(id: string): Promise<void> {
        await this.scoped.rows.removeAsync(await this.handleOf(id));
    }

    async restore(id: string): Promise<void> {
        const row = await this.unscoped.rows.firstAsync(([x, p]) => x._id === p.id, { id });
        row.deletedAt = null;
        await this.unscoped.saveChangesAsync();
    }

    async all(): Promise<SoftRow[]> {
        return (await this.unscoped.rows.toArrayAsync())
            .map(row => ({ _id: row._id, name: row.name, deleted: row.deletedAt != null }))
            .sort((left, right) => left._id.localeCompare(right._id));
    }

    async visible(): Promise<string[]> {
        return (await this.scoped.rows.toArrayAsync()).map(row => row._id).sort();
    }

    async audit(): Promise<string[]> {
        return (await this.unscoped.history.toArrayAsync()).map(row => `${row.rowId}|${row.operation}|${row.fields}`).sort();
    }

    dispose(): void {
        this.scoped[Symbol.dispose]();
        this.unscoped[Symbol.dispose]();
    }

    private async handleOf(id: string): Promise<Row> {
        const known = this.handles.get(id) ?? await this.scoped.rows.firstAsync(([x, p]) => x._id === p.id, { id });
        this.handles.set(id, known);
        return known;
    }
}

type SoftDeleteCommand = fc.AsyncCommand<SoftDeleteModel, SoftDeleteSystem>;

const expectSystemMatches = async (model: SoftDeleteModel, system: SoftDeleteSystem) => {
    expect(await system.all()).toEqual([...model.committed.values()].sort((left, right) => left._id.localeCompare(right._id)));
    expect(await system.visible()).toEqual(model.visible());
    expect(await system.audit()).toEqual([...model.audit].sort());
};

const idArbitrary = fc.integer({ min: 0, max: MODEL_ID_COUNT - 1 }).map(index => `row-${index}`);

const nameArbitrary = fc.constantFrom('alpha', 'bravo', 'charlie');

class AddCommand implements SoftDeleteCommand {
    constructor(private readonly id: string, private readonly name: string) { }

    check(model: Readonly<SoftDeleteModel>): boolean {
        return model.committed.has(this.id) === false && model.adds.has(this.id) === false;
    }

    async run(model: SoftDeleteModel, system: SoftDeleteSystem): Promise<void> {
        await system.add(this.id, this.name);
        model.adds.set(this.id, { _id: this.id, name: this.name, deleted: false });
        await expectSystemMatches(model, system);
    }

    toString(): string {
        return `add(${this.id}, ${this.name})`;
    }
}

class RenameCommand implements SoftDeleteCommand {
    constructor(private readonly pick: number, private readonly name: string) { }

    check(model: Readonly<SoftDeleteModel>): boolean {
        return model.editable().length > 0;
    }

    async run(model: SoftDeleteModel, system: SoftDeleteSystem): Promise<void> {
        const id = pickCandidate(model.editable(), this.pick);

        await system.rename(id, this.name);
        model.local.set(id, { ...model.current(id), name: this.name });
        await expectSystemMatches(model, system);
    }

    toString(): string {
        return `rename(#${this.pick}, ${this.name})`;
    }
}

class RemoveCommand implements SoftDeleteCommand {
    constructor(private readonly pick: number) { }

    check(model: Readonly<SoftDeleteModel>): boolean {
        return model.editable().length > 0;
    }

    async run(model: SoftDeleteModel, system: SoftDeleteSystem): Promise<void> {
        const id = pickCandidate(model.editable(), this.pick);

        await system.remove(id);
        model.local.set(id, { ...model.current(id), deleted: true });
        await expectSystemMatches(model, system);
    }

    toString(): string {
        return `remove(#${this.pick})`;
    }
}

class RestoreCommand implements SoftDeleteCommand {
    constructor(private readonly pick: number) { }

    check(model: Readonly<SoftDeleteModel>): boolean {
        return model.deleted().length > 0;
    }

    async run(model: SoftDeleteModel, system: SoftDeleteSystem): Promise<void> {
        const id = pickCandidate(model.deleted(), this.pick);

        await system.restore(id);
        model.committed.set(id, { ...required(model.committed.get(id), `row ${id}`), deleted: false });
        await expectSystemMatches(model, system);
    }

    toString(): string {
        return `restore(#${this.pick})`;
    }
}

class SaveCommand implements SoftDeleteCommand {
    check(): boolean {
        return true;
    }

    async run(model: SoftDeleteModel, system: SoftDeleteSystem): Promise<void> {
        await system.scoped.saveChangesAsync();
        model.commit();
        await expectSystemMatches(model, system);
    }

    toString(): string {
        return 'save()';
    }
}

const softDeleteCommands: fc.Arbitrary<SoftDeleteCommand>[] = [
    fc.tuple(idArbitrary, nameArbitrary).map(([id, name]) => new AddCommand(id, name)),
    fc.tuple(fc.nat(), nameArbitrary).map(([pick, name]) => new RenameCommand(pick, name)),
    fc.nat().map(pick => new RemoveCommand(pick)),
    fc.nat().map(pick => new RestoreCommand(pick)),
    fc.constant(new SaveCommand()),
];

describe('soft delete and audit model', () => {
    it('hides exactly the removed rows, restores them, and audits every saved change once', async () => {
        await fc.assert(fc.asyncProperty(fc.commands(softDeleteCommands, { maxCommands: 30, size: 'max' }), async commands => {
            const system = new SoftDeleteSystem();

            try {
                await fc.asyncModelRun(() => ({ model: new SoftDeleteModel(), real: system }), commands);
            } finally {
                system.dispose();
            }
        }));
    }, configuredRuns() * 1_000);
});
