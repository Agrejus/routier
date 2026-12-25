import { describe, expect, it } from '@jest/globals';
import {
    firstItem,
    heldItemSchema,
    heldSave,
    pendingCounts,
    saved,
    seededImmutable,
    seedRow,
    storedNames,
    storedRows,
} from './editDuringSave.test.helpers';

const updatedWhileHeld = async () => {
    const opened = await seededImmutable();
    opened.store.items.update(opened.item, { name: 'v1' });
    const { saving } = await heldSave(opened.plugin, opened.store);
    opened.store.items.update(opened.item, { name: 'v2' });

    return { ...opened, saving };
};

describe('an immutable update made while a save is held', () => {
    it('is stored by the next save', async () => {
        const { plugin, store, reader, saving } = await updatedWhileHeld();
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect(await storedNames(reader)).toEqual(['v2']);
    });

    it('is not stored by the save that was held', async () => {
        const { plugin, reader, saving } = await updatedWhileHeld();
        plugin.land();

        expect(await saving).toBe(true);
        expect(await storedNames(reader)).toEqual(['v1']);
    });

    it('stays pending with the stored value as previous', async () => {
        const { plugin, store, saving } = await updatedWhileHeld();
        plugin.land();
        await saving;

        const [update] = (await store.previewChangesAsync()).get(heldItemSchema.id)?.updates ?? [];

        expect(update?.delta).toEqual({ name: 'v2' });
        expect(update?.previous).toEqual({ name: 'v1' });
    });

    it('leaves nothing pending after the next save', async () => {
        const { plugin, store, saving } = await updatedWhileHeld();
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('stays pending when the save fails', async () => {
        const { plugin, store, reader, saving } = await updatedWhileHeld();
        plugin.refuse();

        expect(await saving).toBe(false);
        expect(await pendingCounts(store)).toEqual({ adds: 0, updates: 1, removes: 0 });

        await saved(plugin, store);

        expect(await storedNames(reader)).toEqual(['v2']);
    });

    it('settles clean on the newer value when a second held save lands after the first', async () => {
        const { plugin, store, reader, saving } = await updatedWhileHeld();
        const second = await heldSave(plugin, store);

        plugin.land(0);
        await saving;
        plugin.land(0);

        expect(await second.saving).toBe(true);
        expect(await storedNames(reader)).toEqual(['v2']);
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('settles clean when set back to the value the save sent', async () => {
        const { plugin, store, item, saving } = await updatedWhileHeld();
        store.items.update(item, { name: 'v1' });
        plugin.land();
        await saving;

        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('keeps the first update of another row', async () => {
        const { plugin, store, reader, item } = await seededImmutable();
        const other = firstItem(await store.items.addAsync(seedRow('b')));
        await saved(plugin, store);
        store.items.update(item, { name: 'v1' });
        const { saving } = await heldSave(plugin, store);
        store.items.update(other, { name: 'other' });
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect((await storedRows(reader)).map(row => row.name).sort()).toEqual(['other', 'v1']);
    });

    it('keeps a change to another property of the same row', async () => {
        const { plugin, store, reader, item } = await seededImmutable();
        store.items.update(item, { name: 'v1' });
        const { saving } = await heldSave(plugin, store);
        store.items.update(item, { nickname: 'later' });
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect(await storedRows(reader)).toMatchObject([{ name: 'v1', nickname: 'later' }]);
    });
});

describe('an immutable save held with no update made meanwhile', () => {
    it('leaves nothing pending', async () => {
        const { plugin, store, item } = await seededImmutable();
        store.items.update(item, { name: 'v1' });
        const { saving } = await heldSave(plugin, store);
        plugin.land();
        await saving;

        expect(await store.hasChangesAsync()).toBe(false);
    });
});
