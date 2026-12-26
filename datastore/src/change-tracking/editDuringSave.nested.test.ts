import { describe, expect, it } from '@jest/globals';
import { HeldItem, heldSave, saved, seededProxy, storedRows } from './editDuringSave.test.helpers';

const editedWhileHeld = async (edit: (item: HeldItem) => void) => {
    const opened = await seededProxy();
    const { plugin, store, item } = opened;
    item.name = 'v1';
    const { saving } = await heldSave(plugin, store);
    edit(item);
    plugin.land();
    await saving;

    return opened;
};

const storedAfterNextSave = async (opened: Awaited<ReturnType<typeof editedWhileHeld>>) => {
    await saved(opened.plugin, opened.store);
    const [row] = await storedRows(opened.reader);

    return row;
};

describe('a nested edit made while a save is held', () => {
    it('keeps a nested property', async () => {
        const opened = await editedWhileHeld(item => { item.address.city = 'Lyon'; });

        expect(opened.item.address).toEqual({ city: 'Lyon', zip: '75001' });
        expect((await storedAfterNextSave(opened))?.address).toEqual({ city: 'Lyon', zip: '75001' });
    });

    it('keeps a replaced nested object', async () => {
        const opened = await editedWhileHeld(item => { item.address = { city: 'Nice', zip: '06000' }; });

        expect(opened.item.address).toEqual({ city: 'Nice', zip: '06000' });
        expect((await storedAfterNextSave(opened))?.address).toEqual({ city: 'Nice', zip: '06000' });
    });

    it('keeps a pushed array element', async () => {
        const opened = await editedWhileHeld(item => { item.tags.push('z'); });

        expect(opened.item.tags).toEqual(['x', 'y', 'z']);
        expect((await storedAfterNextSave(opened))?.tags).toEqual(['x', 'y', 'z']);
    });

    it('keeps a spliced array', async () => {
        const opened = await editedWhileHeld(item => { item.tags.splice(0, 1); });

        expect(opened.item.tags).toEqual(['y']);
        expect((await storedAfterNextSave(opened))?.tags).toEqual(['y']);
    });

    it('keeps a deleted optional property', async () => {
        const opened = await editedWhileHeld(item => { delete item.nickname; });

        expect(opened.item.nickname).toBeUndefined();
        expect(await opened.store.hasChangesAsync()).toBe(true);
    });

    it('keeps tracking through an array reference taken before the save', async () => {
        const opened = await seededProxy();
        const { plugin, store, item } = opened;
        const tags = item.tags;
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        tags.push('z');
        plugin.land();
        await saving;

        tags.push('w');

        expect(item.tags).toEqual(['x', 'y', 'z', 'w']);
        expect((await storedAfterNextSave(opened))?.tags).toEqual(['x', 'y', 'z', 'w']);
    });

    it('settles clean when a nested edit is set back to the value the save sent', async () => {
        const opened = await seededProxy();
        const { plugin, store, item } = opened;
        item.address.city = 'Lyon';
        const { saving } = await heldSave(plugin, store);
        item.address.city = 'Nice';
        item.address.city = 'Lyon';
        plugin.land();
        await saving;

        expect(item.address.city).toBe('Lyon');
        expect(await store.hasChangesAsync()).toBe(false);
    });
});
