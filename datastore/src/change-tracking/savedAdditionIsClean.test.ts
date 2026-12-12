import { afterEach, describe, expect, it } from '@jest/globals';
import { uuidv4 } from '@routier/core';
import { s } from '@routier/core/schema';
import { MemoryPlugin } from '@routier/memory-plugin';
import { required } from '@routier/test-utils/arbitraries/changeOps';
import { DataStore } from '../DataStore';

const schema = s.define('saved_addition_rows', {
    _id: s.string().key(),
    name: s.string(),
    category: s.string(),
}).compile();

class RowStore extends DataStore {
    rows = this.collection(schema).proxy().create();
}

const stores: RowStore[] = [];

const open = (database: string) => {
    const store = new RowStore(new MemoryPlugin(database));
    stores.push(store);
    return store;
};

afterEach(() => {
    for (const store of stores.splice(0)) {
        store[Symbol.dispose]();
    }
});

const savedEditedAddition = async (store: RowStore) => {
    const added = required((await store.rows.addAsync({ _id: 'a', name: 'n', category: 'tools' }))[0], 'added row');
    added.category = 'food';
    await store.saveChangesAsync();
    return added;
};

describe('defect #74: an addition edited before its save', () => {
    it('is clean once saved', async () => {
        const store = open(`saved-addition-${uuidv4()}`);

        await savedEditedAddition(store);

        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('sends only a later edit in the next save', async () => {
        const store = open(`saved-addition-${uuidv4()}`);
        const added = await savedEditedAddition(store);

        added.name = 'changed';
        const updates = (await store.previewChangesAsync()).get(schema.id)?.updates ?? [];

        expect(updates.map(update => update.delta)).toEqual([{ name: 'changed' }]);
    });

    it('keeps a later unsaved edit through a re-read', async () => {
        const database = `saved-addition-${uuidv4()}`;
        const store = open(database);
        const added = await savedEditedAddition(store);

        added.name = 'changed';
        await store.rows.toArrayAsync();
        await store.saveChangesAsync();

        expect(await open(database).rows.toArrayAsync()).toEqual([{ _id: 'a', name: 'changed', category: 'food' }]);
    });
});
