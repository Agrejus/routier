import { afterEach } from '@jest/globals';
import type { BulkPersistResult } from '@routier/core/collections';
import type { DbPluginBulkPersistEvent } from '@routier/core/plugins';
import { PluginEventResult, type PluginEventCallbackPartialResult } from '@routier/core/results';
import { s, type CompiledSchema, type InferType, type SchemaId } from '@routier/core/schema';
import { uuid } from '@routier/core/utilities';
import { MemoryPlugin } from '@routier/memory-plugin';
import { DataStore } from '../DataStore';

export const heldItemSchema = s.define('editDuringSaveHeldItems', {
    id: s.string().key(),
    name: s.string(),
    nickname: s.string().optional(),
    address: s.object({ city: s.string(), zip: s.string() }),
    tags: s.array(s.string()),
}).compile();

export const identityItemSchema = s.define('editDuringSaveHeldIdentityItems', {
    id: s.string().key().identity(),
    name: s.string(),
}).compile();

export type HeldItemRoot = typeof heldItemSchema extends CompiledSchema<infer T> ? T : never;
export type HeldItem = InferType<HeldItemRoot>;

export class HeldItemStore extends DataStore {
    items = this.collection(heldItemSchema).proxy().create();
}

class HeldDiffStore extends DataStore {
    items = this.collection(heldItemSchema).diff().create();
}

class HeldImmutableStore extends DataStore {
    items = this.collection(heldItemSchema).immutable().create();
}

type HeldSave = { event: DbPluginBulkPersistEvent; done: PluginEventCallbackPartialResult<BulkPersistResult> };

class HeldSaves extends MemoryPlugin {
    readonly held: HeldSave[] = [];

    override bulkPersist(event: DbPluginBulkPersistEvent, done: PluginEventCallbackPartialResult<BulkPersistResult>): void {
        this.held.push({ event, done });
    }

    async holding(count: number) {
        for (let tick = 0; tick < 100 && this.held.length < count; tick++) {
            await new Promise(resolve => setImmediate(resolve));
        }

        if (this.held.length < count) {
            throw new Error(`expected ${count} held saves, found ${this.held.length}`);
        }
    }

    land(index = 0) {
        const { event, done } = this.take(index);
        super.bulkPersist(event, done);
    }

    refuse(index = 0) {
        const { event, done } = this.take(index);
        done(PluginEventResult.error(event.id, new Error('the database refused the save')));
    }

    private take(index: number): HeldSave {
        const [save] = this.held.splice(index, 1);

        if (save === undefined) {
            throw new Error(`no save is held at ${index}`);
        }

        return save;
    }
}

const opened: DataStore[] = [];

afterEach(() => {
    for (const store of opened.splice(0)) {
        store[Symbol.dispose]();
    }
});

const keep = <TStore extends DataStore>(store: TStore): TStore => {
    opened.push(store);

    return store;
};

const heldPlugin = () => new HeldSaves(`edit-during-save-held-${uuid(8)}`);

const openPlugin = () => {
    const plugin = heldPlugin();

    return { plugin, reader: keep(new HeldItemStore(plugin)) };
};

export const openWith = <TStore extends DataStore>(create: (plugin: HeldSaves) => TStore) => {
    const plugin = heldPlugin();

    return { plugin, reader: keep(create(plugin)), store: keep(create(plugin)) };
};

export const openDiff = () => {
    const { plugin, reader } = openPlugin();

    return { plugin, reader, store: keep(new HeldDiffStore(plugin)) };
};

export const openImmutable = () => {
    const { plugin, reader } = openPlugin();

    return { plugin, reader, store: keep(new HeldImmutableStore(plugin)) };
};

export const heldAddCount = (plugin: HeldSaves, index: number, schemaId: SchemaId) =>
    plugin.held[index]?.event.operation.get(schemaId)?.adds.length ?? 0;

export const openProxy = () => {
    const { plugin, reader } = openPlugin();

    return { plugin, reader, store: keep(new HeldItemStore(plugin)) };
};

export const saved = async (plugin: HeldSaves, store: DataStore) => {
    const saving = store.saveChangesAsync();
    await plugin.holding(1);
    plugin.land();

    return saving;
};

export const heldSave = async (plugin: HeldSaves, store: DataStore) => {
    const count = plugin.held.length + 1;
    const saving = store.saveChangesAsync().then(() => true, () => false);
    await plugin.holding(count);

    return { saving };
};

export const firstItem = <T>(items: T[]): T => {
    const [item] = items;

    if (item === undefined) {
        throw new Error('the add returned nothing');
    }

    return item;
};

export const seedName = 'v0';

export const seedRow = (id = 'a') => ({ id, name: seedName, nickname: 'nick', address: { city: 'Paris', zip: '75001' }, tags: ['x', 'y'] });

const seedWith = async <TItem>(plugin: HeldSaves, store: DataStore, add: () => Promise<TItem[]>) => {
    const item = firstItem(await add());
    await saved(plugin, store);

    return item;
};

export const seededProxy = async () => {
    const opened = openProxy();
    const item = await seedWith(opened.plugin, opened.store, () => opened.store.items.addAsync(seedRow()));

    return { ...opened, item };
};

export const seededDiff = async () => {
    const { plugin, reader } = openPlugin();
    const store = keep(new HeldDiffStore(plugin));
    const item = await seedWith(plugin, store, () => store.items.addAsync(seedRow()));

    return { plugin, reader, store, item };
};

export const seededImmutable = async () => {
    const { plugin, reader } = openPlugin();
    const store = keep(new HeldImmutableStore(plugin));
    const item = await seedWith(plugin, store, () => store.items.addAsync(seedRow()));

    return { plugin, reader, store, item };
};

export const storedRows = async (reader: HeldItemStore) => reader.items.toArrayAsync();

export const storedNames = async (reader: HeldItemStore) => (await storedRows(reader)).map(row => row.name);

export const storedIds = async (reader: HeldItemStore) => (await storedRows(reader)).map(row => row.id).sort();

export const seededPair = async () => {
    const opened = await seededProxy();
    const other = firstItem(await opened.store.items.addAsync(seedRow('b')));
    await saved(opened.plugin, opened.store);

    return { ...opened, other };
};

export const pendingCounts = async (store: DataStore) => {
    const changes = (await store.previewChangesAsync()).get(heldItemSchema.id);

    return { adds: changes?.adds.length ?? 0, updates: changes?.updates.length ?? 0, removes: changes?.removes.length ?? 0 };
};

export const heldTags = (plugin: HeldSaves, index: number) =>
    [...(plugin.held[index]?.event.operation.get(heldItemSchema.id)?.tags.values() ?? [])];
