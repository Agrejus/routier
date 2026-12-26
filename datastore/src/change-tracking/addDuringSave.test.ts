import { describe, expect, it } from '@jest/globals';
import {
    firstItem,
    heldSave,
    pendingCounts,
    saved,
    seededImmutable,
    seededProxy,
    seedRow,
    storedIds,
    storedRows,
} from './editDuringSave.test.helpers';

const addedWhileHeld = async () => {
    const opened = await seededProxy();
    opened.item.name = 'v1';
    const { saving } = await heldSave(opened.plugin, opened.store);
    const added = firstItem(await opened.store.items.addAsync(seedRow('b')));

    return { ...opened, saving, added };
};

describe('an add made while a save is held', () => {
    it('is stored by the next save', async () => {
        const { plugin, store, reader, saving } = await addedWhileHeld();
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect(await storedIds(reader)).toEqual(['a', 'b']);
    });

    it('is not stored by the save that was held', async () => {
        const { plugin, reader, saving } = await addedWhileHeld();
        plugin.land();

        expect(await saving).toBe(true);
        expect(await storedIds(reader)).toEqual(['a']);
    });

    it('stays the one pending add once the save lands', async () => {
        const { plugin, store, saving } = await addedWhileHeld();
        plugin.land();
        await saving;

        expect(await pendingCounts(store)).toEqual({ adds: 1, updates: 0, removes: 0 });
    });

    it('leaves nothing pending after the next save', async () => {
        const { plugin, store, saving } = await addedWhileHeld();
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('stays pending with the held edit when the save fails', async () => {
        const { plugin, store, reader, saving } = await addedWhileHeld();
        plugin.refuse();

        expect(await saving).toBe(false);
        expect(await pendingCounts(store)).toEqual({ adds: 1, updates: 1, removes: 0 });

        await saved(plugin, store);

        expect(await storedIds(reader)).toEqual(['a', 'b']);
    });

    it('is stored once by a second save held behind the first, landing in order', async () => {
        const { plugin, store, reader, saving } = await addedWhileHeld();
        const second = await heldSave(plugin, store);

        plugin.land(0);
        await saving;
        plugin.land(0);

        expect(await second.saving).toBe(true);
        expect(await storedIds(reader)).toEqual(['a', 'b']);
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('is stored once by a second save held behind the first, landing out of order', async () => {
        const { plugin, store, reader, saving } = await addedWhileHeld();
        const second = await heldSave(plugin, store);

        plugin.land(1);
        await second.saving;
        plugin.land(0);

        expect(await saving).toBe(true);
        expect(await storedIds(reader)).toEqual(['a', 'b']);
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('leaves an add the held save sent settled and the later one pending', async () => {
        const { plugin, store, reader } = await seededProxy();
        await store.items.addAsync(seedRow('b'));
        const { saving } = await heldSave(plugin, store);
        await store.items.addAsync(seedRow('c'));
        plugin.land();
        await saving;

        expect(await storedIds(reader)).toEqual(['a', 'b']);
        expect(await pendingCounts(store)).toEqual({ adds: 1, updates: 0, removes: 0 });

        await saved(plugin, store);

        expect(await storedIds(reader)).toEqual(['a', 'b', 'c']);
    });

    it('keeps two adds made while the save is held', async () => {
        const { plugin, store, reader, saving } = await addedWhileHeld();
        await store.items.addAsync(seedRow('c'));
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect(await storedIds(reader)).toEqual(['a', 'b', 'c']);
    });

    it('can still be updated on an immutable collection once the save lands', async () => {
        const { plugin, store, reader, item } = await seededImmutable();
        store.items.update(item, { name: 'v1' });
        const { saving } = await heldSave(plugin, store);
        const added = firstItem(await store.items.addAsync(seedRow('b')));
        plugin.land();
        await saving;

        store.items.update(added, { name: 'v9' });
        await saved(plugin, store);

        expect((await storedRows(reader)).find(row => row.id === 'b')?.name).toBe('v9');
    });
});

describe('a save held with no add made meanwhile', () => {
    it('leaves no add pending', async () => {
        const { plugin, store, item } = await seededProxy();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        plugin.land();
        await saving;

        expect(await pendingCounts(store)).toEqual({ adds: 0, updates: 0, removes: 0 });
    });
});
