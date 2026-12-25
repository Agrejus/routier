import { describe, expect, it } from '@jest/globals';
import { ConcurrencyDbPlugin, type IDbPlugin } from '@routier/core';
import { etags, s } from '@routier/core/schema';
import { DataStore } from '../DataStore';
import { firstItem, heldSave, openWith, saved } from './editDuringSave.test.helpers';

const versionedSchema = s.define('diffEtagDuringSaveItems', {
    id: s.string().key(),
    name: s.string(),
    version: s.number().etag(etags.numeric).optional(),
}).compile();

class VersionedDiffStore extends DataStore {
    constructor(plugin: IDbPlugin) {
        super(plugin);
    }

    items = this.collection(versionedSchema).diff().create();
}

const storedVersion = async (store: VersionedDiffStore) => firstItem(await store.items.toArrayAsync()).version;

const editedWhileHeld = async () => {
    const opened = openWith(plugin => new VersionedDiffStore(new ConcurrencyDbPlugin(plugin)));
    const item = firstItem(await opened.store.items.addAsync({ id: 'a', name: 'v0' }));
    await saved(opened.plugin, opened.store);
    item.name = 'v1';
    const { saving } = await heldSave(opened.plugin, opened.store);
    item.name = 'v2';
    opened.plugin.land();
    await saving;

    return { ...opened, item };
};

describe('a diff-tracked edit with an etag made while a save is held', () => {
    it('takes the etag the held save stored', async () => {
        const { reader, item } = await editedWhileHeld();

        expect(item.version).toBe(await storedVersion(reader));
    });

    it('keeps its edit', async () => {
        const { item } = await editedWhileHeld();

        expect(item.name).toBe('v2');
    });

    it('is stored by the next checked save', async () => {
        const { plugin, store, reader } = await editedWhileHeld();

        await saved(plugin, store);

        expect(firstItem(await reader.items.toArrayAsync()).name).toBe('v2');
        expect(await store.hasChangesAsync()).toBe(false);
    });
});
