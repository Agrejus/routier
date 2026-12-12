import { afterEach, describe, expect, it } from '@jest/globals';
import { s } from '@routier/core/schema';
import { uuid } from '@routier/core/utilities';
import type { BulkPersistResult } from '@routier/core/collections';
import type { DbPluginBulkPersistEvent } from '@routier/core/plugins';
import type { PluginEventCallbackPartialResult } from '@routier/core/results';
import { MemoryPlugin } from '@routier/memory-plugin';
import { DataStore } from '../DataStore';

const itemSchema = s.define('editDuringSaveItems', { id: s.string().key(), name: s.string() }).compile();

class ItemStore extends DataStore {
    items = this.collection(itemSchema).proxy().create();
}

class SlowSaves extends MemoryPlugin {
    override bulkPersist(event: DbPluginBulkPersistEvent, done: PluginEventCallbackPartialResult<BulkPersistResult>): void {
        setImmediate(() => super.bulkPersist(event, done));
    }
}

const stores: ItemStore[] = [];

afterEach(() => {
    for (const store of stores.splice(0)) {
        store[Symbol.dispose]();
    }
});

const editedWhileSaving = async () => {
    const plugin = new SlowSaves(`edit-during-save-${uuid(8)}`);
    const store = new ItemStore(plugin);
    const reader = new ItemStore(plugin);
    stores.push(store, reader);

    const [item] = await store.items.addAsync({ id: 'a', name: 'v0' });
    await store.saveChangesAsync();
    if (item === undefined) {
        throw new Error('the add returned nothing');
    }

    item.name = 'v1';
    const saving = store.saveChangesAsync();
    item.name = 'v2';
    await saving;

    return { store, reader, item };
};

describe('an edit made while a save is in flight', () => {
    it.failing('keeps its value in memory (known defect #76)', async () => {
        const { item } = await editedWhileSaving();

        expect(item.name).toBe('v2');
    });

    it.failing('is saved by the next save (known defect #76)', async () => {
        const { store, reader } = await editedWhileSaving();

        await store.saveChangesAsync();

        expect((await reader.items.toArrayAsync()).map(row => row.name)).toEqual(['v2']);
    });
});
