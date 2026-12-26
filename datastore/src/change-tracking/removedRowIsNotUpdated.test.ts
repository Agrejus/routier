import { afterEach, describe, expect, it } from '@jest/globals';
import { uuidv4 } from '@routier/core';
import { s } from '@routier/core/schema';
import { MemoryPlugin } from '@routier/memory-plugin';
import { DataStore } from '../DataStore';

const schema = s.define('removed_row_rows', {
    _id: s.string().key(),
    name: s.string(),
}).compile();

class RowStore extends DataStore {
    rows = this.collection(schema).proxy().create();
}

class DiffRowStore extends DataStore {
    rows = this.collection(schema).diff().create();
}

class ImmutableRowStore extends DataStore {
    rows = this.collection(schema).immutable().create();
}

const stores: DataStore[] = [];

afterEach(() => {
    for (const store of stores.splice(0)) {
        store[Symbol.dispose]();
    }
});

const open = <TStore extends DataStore>(Store: new (plugin: MemoryPlugin) => TStore) => {
    const store = new Store(new MemoryPlugin(`removed-row-${uuidv4()}`));
    stores.push(store);
    return store;
};

const editedThenRemoved = async () => {
    const store = open(RowStore);
    await store.rows.addAsync({ _id: 'a', name: 'n' }, { _id: 'b', name: 'm' });
    await store.saveChangesAsync();

    const a = await store.rows.firstAsync(x => x._id === 'a');
    const b = await store.rows.firstAsync(x => x._id === 'b');
    a.name = 'edited';
    b.name = 'edited';
    await store.rows.removeAsync(a);

    return store;
};

const editedThenRemovedInDiffMode = async () => {
    const store = open(DiffRowStore);
    await store.rows.addAsync({ _id: 'a', name: 'n' });
    await store.saveChangesAsync();

    const a = await store.rows.firstAsync(x => x._id === 'a');
    a.name = 'edited';
    await store.rows.removeAsync(a);

    return store;
};

describe('defect #94: a row edited and then removed before one save', () => {
    it('is sent as a removal only', async () => {
        const changes = (await (await editedThenRemoved()).previewChangesAsync()).get(schema.id);

        expect(changes?.removes.map(row => row._id)).toEqual(['a']);
        expect(changes?.updates.map(update => update.entity._id)).toEqual(['b']);
    });

    it('is counted as a removal only when saved', async () => {
        const { aggregate } = await (await editedThenRemoved()).saveChangesAsync();

        expect(aggregate).toEqual({ size: 2, adds: 0, updates: 1, removes: 1 });
    });

    it('removes the stored state of the row in proxy mode', async () => {
        const changes = (await (await editedThenRemoved()).previewChangesAsync()).get(schema.id);

        expect(changes?.removes).toEqual([{ _id: 'a', name: 'n' }]);
    });

    it('removes the stored state of the row in diff mode', async () => {
        const changes = (await (await editedThenRemovedInDiffMode()).previewChangesAsync()).get(schema.id);

        expect(changes?.removes).toEqual([{ _id: 'a', name: 'n' }]);
        expect(changes?.updates).toEqual([]);
    });

    it('removes the stored state of the row in immutable mode', async () => {
        const store = open(ImmutableRowStore);
        await store.rows.addAsync({ _id: 'a', name: 'n' });
        await store.saveChangesAsync();

        const a = await store.rows.firstAsync(x => x._id === 'a');
        await store.rows.removeAsync(store.rows.update(a, { name: 'edited' }));

        expect((await store.previewChangesAsync()).get(schema.id)?.removes).toEqual([{ _id: 'a', name: 'n' }]);
    });

    it('stays removed after a later save', async () => {
        const store = await editedThenRemoved();
        await store.saveChangesAsync();
        await store.saveChangesAsync();

        expect(await store.rows.toArrayAsync()).toEqual([{ _id: 'b', name: 'edited' }]);
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('stays removed after a later save in diff mode', async () => {
        const store = await editedThenRemovedInDiffMode();
        await store.saveChangesAsync();
        await store.saveChangesAsync();

        expect(await store.rows.toArrayAsync()).toEqual([]);
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('removes a row this store never read as it was given', async () => {
        const store = open(RowStore);

        await store.rows.removeAsync({ _id: 'z', name: 'given' });

        expect((await store.previewChangesAsync()).get(schema.id)?.removes).toEqual([{ _id: 'z', name: 'given' }]);
    });

    it('saves the removal of a row this store never read', async () => {
        const store = open(RowStore);

        await store.rows.removeAsync({ _id: 'z', name: 'given' });
        await store.saveChangesAsync();

        expect(await store.hasChangesAsync()).toBe(false);
    });
});
