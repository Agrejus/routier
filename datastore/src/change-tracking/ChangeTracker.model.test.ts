import { describe, expect, it } from '@jest/globals';
import fc from 'fast-check';
import { uuidv4 } from '@routier/core';
import { CompiledSchema, InferType, s } from '@routier/core/schema';
import { MemoryPlugin } from '@routier/memory-plugin';
import {
    addOpArbitrary,
    applyFieldChange,
    assignFieldChange,
    changedFields,
    configuredRuns,
    describeChange,
    fieldPatch,
    pickCandidate,
    removeOpArbitrary,
    required,
    seedRowsArbitrary,
    sortedRows,
    updateOpArbitrary,
} from '@routier/test-utils/arbitraries/changeOps';
import type { AddOp, FieldChange, ModelField, ModelRow, RemoveOp, UpdateOp } from '@routier/test-utils/arbitraries/changeOps';
import { Collection } from '../collections/Collection';
import { DataStore } from '../DataStore';

const schema = s.define('tracking_model_rows', {
    _id: s.string().key(),
    name: s.string(),
    category: s.string(),
    price: s.number(),
}).compile();

type Definition = typeof schema extends CompiledSchema<infer T> ? T : never;

type Row = InferType<typeof schema>;

type Mode = 'proxy' | 'diff' | 'immutable';

type TrackedStore = DataStore & { readonly rows: Collection<Definition> };

class ProxyStore extends DataStore {
    rows: Collection<Definition> = this.collection(schema).proxy().create();
}

class DiffStore extends DataStore {
    rows: Collection<Definition> = this.collection(schema).diff().create();
}

class ImmutableStore extends DataStore {
    rows: Collection<Definition> = this.collection(schema).immutable().create();
}

const storeFor = (mode: Mode): TrackedStore => {
    const plugin = new MemoryPlugin(`tracking-model-${uuidv4()}`);

    switch (mode) {
        case 'proxy':
            return new ProxyStore(plugin);
        case 'diff':
            return new DiffStore(plugin);
        case 'immutable':
            return new ImmutableStore(plugin);
    }
};

const toRow = ({ _id, name, category, price }: Row): ModelRow => ({ _id, name, category, price });

type Preview = {
    readonly adds: ModelRow[];
    readonly updates: { readonly row: ModelRow; readonly delta: Partial<Record<ModelField, string | number>> }[];
    readonly removes: ModelRow[];
};

class TrackedSystem {
    readonly store: TrackedStore;
    private readonly handles = new Map<string, Row>();

    constructor(readonly mode: Mode) {
        this.store = storeFor(mode);
    }

    async seed(rows: readonly ModelRow[]): Promise<void> {
        await this.store.rows.addAsync(...rows.map(row => ({ ...row })));
        await this.store.saveChangesAsync();

        for (const row of await this.store.rows.toArrayAsync()) {
            this.handles.set(row._id, row);
        }
    }

    async add(row: ModelRow): Promise<void> {
        for (const added of await this.store.rows.addAsync({ ...row })) {
            this.handles.set(added._id, added);
        }
    }

    set(id: string, change: FieldChange): void {
        const handle = this.handleOf(id);

        if (this.mode === 'immutable') {
            this.handles.set(id, this.store.rows.update(handle, fieldPatch(change)));
            return;
        }

        assignFieldChange(handle, change);
    }

    async remove(id: string): Promise<void> {
        await this.store.rows.removeAsync(this.handleOf(id));
    }

    async save(removed: readonly string[]): Promise<void> {
        await this.store.saveChangesAsync();
        removed.forEach(id => this.handles.delete(id));
    }

    async preview(): Promise<Preview> {
        const changes = (await this.store.previewChangesAsync()).get<Definition>(schema.id);

        return {
            adds: sortedRows((changes?.adds ?? []).map(toRow)),
            updates: (changes?.updates ?? [])
                .map(update => ({ row: toRow(update.entity), delta: { ...update.delta } }))
                .sort((left, right) => left.row._id.localeCompare(right.row._id)),
            removes: sortedRows((changes?.removes ?? []).map(toRow)),
        };
    }

    private handleOf(id: string): Row {
        return required(this.handles.get(id), `handle for ${id}`);
    }
}

class TrackingModel {
    readonly committed: Map<string, ModelRow>;
    readonly local: Map<string, ModelRow>;
    readonly patched = new Map<string, Set<ModelField>>();
    readonly adds = new Map<string, ModelRow>();
    readonly removes = new Set<string>();

    constructor(readonly mode: Mode, seed: readonly ModelRow[]) {
        this.committed = new Map(seed.map(row => [row._id, row]));
        this.local = new Map(this.committed);
    }

    settable(): string[] {
        return [...this.local.keys(), ...this.adds.keys()].filter(id => this.removes.has(id) === false).sort();
    }

    removable(): string[] {
        return [...this.committed.keys()].filter(id => this.removes.has(id) === false).sort();
    }

    expectedUpdates(): Preview['updates'] {
        return [...this.local.values()]
            .filter(row => this.removes.has(row._id) === false)
            .flatMap(row => {
                const fields = this.deltaFields(row);
                return fields == null ? [] : [{ row, delta: Object.fromEntries(fields.map(field => [field, row[field]])) }];
            })
            .sort((left, right) => left.row._id.localeCompare(right.row._id));
    }

    expected(): Preview {
        return {
            adds: sortedRows(this.adds.values()),
            updates: this.expectedUpdates(),
            removes: sortedRows([...this.removes].flatMap(id => this.committed.get(id) ?? [])),
        };
    }

    commit(): void {
        this.local.forEach((row, id) => this.committed.set(id, row));
        this.removes.forEach(id => this.committed.delete(id));
        this.adds.forEach((row, id) => this.committed.set(id, row));
        this.local.clear();
        this.committed.forEach((row, id) => this.local.set(id, row));
        this.patched.clear();
        this.adds.clear();
        this.removes.clear();
    }

    private deltaFields(row: ModelRow): ModelField[] | undefined {
        const committed = this.committed.get(row._id);
        const changed = committed == null ? [] : changedFields(committed, row);

        switch (this.mode) {
            case 'proxy':
                return changed.length === 0 ? undefined : changed;
            case 'diff':
                return changed.length === 0 ? undefined : [];
            case 'immutable': {
                const patched = this.patched.get(row._id);
                return patched == null ? undefined : [...patched].sort();
            }
        }
    }
}

type TrackingCommand = fc.AsyncCommand<TrackingModel, TrackedSystem>;

const expectTrackerMatches = async (model: TrackingModel, system: TrackedSystem) => {
    const expected = model.expected();
    const preview = await system.preview();

    expect({ ...preview, updates: preview.updates.map(update => ({ ...update, delta: sortedDelta(update.delta) })) }).toEqual(expected);
    expect(await system.store.hasChangesAsync()).toBe(expected.adds.length + expected.updates.length + expected.removes.length > 0);
};

const sortedDelta = (delta: Preview['updates'][number]['delta']) =>
    Object.fromEntries(Object.entries(delta).sort(([left], [right]) => left.localeCompare(right)));

class AddCommand implements TrackingCommand {
    constructor(private readonly op: AddOp) { }

    check(model: Readonly<TrackingModel>): boolean {
        return model.committed.has(this.op.row._id) === false && model.adds.has(this.op.row._id) === false;
    }

    async run(model: TrackingModel, system: TrackedSystem): Promise<void> {
        await system.add(this.op.row);
        model.adds.set(this.op.row._id, this.op.row);
        await expectTrackerMatches(model, system);
    }

    toString(): string {
        return `add(${JSON.stringify(this.op.row)})`;
    }
}

class SetCommand implements TrackingCommand {
    constructor(private readonly op: UpdateOp) { }

    check(model: Readonly<TrackingModel>): boolean {
        return model.settable().length > 0;
    }

    async run(model: TrackingModel, system: TrackedSystem): Promise<void> {
        const id = pickCandidate(model.settable(), this.op.pick);
        const added = model.adds.get(id);

        system.set(id, this.op.change);

        if (added != null) {
            model.adds.set(id, applyFieldChange(added, this.op.change));
        } else {
            setCommitted(model, id, this.op.change);
        }

        await expectTrackerMatches(model, system);
    }

    toString(): string {
        return `set(#${this.op.pick}, ${describeChange(this.op.change)})`;
    }
}

const setCommitted = (model: TrackingModel, id: string, change: FieldChange) => {
    model.local.set(id, applyFieldChange(required(model.local.get(id), `row ${id}`), change));
    model.patched.set(id, new Set([...(model.patched.get(id) ?? []), change.field]));
};

class RemoveCommand implements TrackingCommand {
    constructor(private readonly op: RemoveOp) { }

    check(model: Readonly<TrackingModel>): boolean {
        return model.removable().length > 0;
    }

    async run(model: TrackingModel, system: TrackedSystem): Promise<void> {
        const id = pickCandidate(model.removable(), this.op.pick);

        await system.remove(id);
        model.removes.add(id);
        model.patched.delete(id);
        await expectTrackerMatches(model, system);
    }

    toString(): string {
        return `remove(#${this.op.pick})`;
    }
}

class SaveCommand implements TrackingCommand {
    check(): boolean {
        return true;
    }

    async run(model: TrackingModel, system: TrackedSystem): Promise<void> {
        await system.save([...model.removes]);
        model.commit();
        await expectTrackerMatches(model, system);
    }

    toString(): string {
        return 'save()';
    }
}

const trackingCommands: fc.Arbitrary<TrackingCommand>[] = [
    addOpArbitrary.map(op => new AddCommand(op)),
    updateOpArbitrary.map(op => new SetCommand(op)),
    updateOpArbitrary.map(op => new SetCommand(op)),
    removeOpArbitrary.map(op => new RemoveCommand(op)),
    fc.constant(new SaveCommand()),
];

describe.each<Mode>(['proxy', 'diff', 'immutable'])('change tracking model (%s)', mode => {
    it('reports exactly the pending adds, deltas and removes, and is clean after every save', async () => {
        await fc.assert(fc.asyncProperty(seedRowsArbitrary, fc.commands(trackingCommands, { maxCommands: 30, size: 'max' }), async (seed, commands) => {
            const system = new TrackedSystem(mode);

            try {
                await system.seed(seed);
                await fc.asyncModelRun(() => ({ model: new TrackingModel(mode, seed), real: system }), commands);
            } finally {
                system.store[Symbol.dispose]();
            }
        }));
    }, configuredRuns() * 1_000);
});
