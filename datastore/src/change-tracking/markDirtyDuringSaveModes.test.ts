import { describe, expect, it } from '@jest/globals';
import { heldItemSchema, heldSave, pendingCounts, saved, seededDiff, seededImmutable, seedName, storedNames } from './editDuringSave.test.helpers';

const immutableMarkedWhileHeld = async () => {
    const opened = await seededImmutable();
    opened.store.items.update(opened.item, { name: 'v1' });
    const { saving } = await heldSave(opened.plugin, opened.store);
    opened.store.items.attachments.markDirty(opened.item);

    return { ...opened, saving };
};

const diffMarkedThenEditedWhileHeld = async () => {
    const opened = await seededDiff();
    opened.store.items.attachments.markDirty(opened.item);
    const { saving } = await heldSave(opened.plugin, opened.store);
    opened.item.name = 'v1';

    return { ...opened, saving };
};

describe('a markDirty() call on an immutable row made while its update is held', () => {
    it('leaves the row to save again', async () => {
        const { plugin, store, saving } = await immutableMarkedWhileHeld();
        plugin.land();
        await saving;

        expect(await store.hasChangesAsync()).toBe(true);
    });

    it('is sent by the next save as marked dirty', async () => {
        const { plugin, store, saving } = await immutableMarkedWhileHeld();
        plugin.land();
        await saving;

        const [update] = (await store.previewChangesAsync()).get(heldItemSchema.id)?.updates ?? [];

        expect(await pendingCounts(store)).toEqual({ adds: 0, updates: 1, removes: 0 });
        expect(update?.changeType).toBe('markedDirty');
    });

    it('is settled by the next save', async () => {
        const { plugin, store, saving } = await immutableMarkedWhileHeld();
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('keeps an update made during the save as well', async () => {
        const { plugin, store, reader, item, saving } = await immutableMarkedWhileHeld();
        store.items.update(item, { nickname: 'n1' });
        plugin.land();
        await saving;

        const [update] = (await store.previewChangesAsync()).get(heldItemSchema.id)?.updates ?? [];
        await saved(plugin, store);

        expect(update?.delta).toEqual({ nickname: 'n1' });
        expect((await reader.items.toArrayAsync()).map(row => row.nickname)).toEqual(['n1']);
        expect(await store.hasChangesAsync()).toBe(false);
    });
});

describe('an immutable row marked dirty only before its save', () => {
    it('is settled by that save', async () => {
        const { plugin, store, item } = await seededImmutable();
        store.items.update(item, { name: 'v1' });
        store.items.attachments.markDirty(item);
        const { saving } = await heldSave(plugin, store);
        plugin.land();
        await saving;

        expect(await store.hasChangesAsync()).toBe(false);
    });
});

describe('an edit made while a diff row marked dirty before the save is held', () => {
    it('keeps its value', async () => {
        const { plugin, item, saving } = await diffMarkedThenEditedWhileHeld();
        plugin.land();
        await saving;

        expect(item.name).toBe('v1');
    });

    it('is not stored by the save that was held', async () => {
        const { plugin, reader, saving } = await diffMarkedThenEditedWhileHeld();
        plugin.land();

        expect(await saving).toBe(true);
        expect(await storedNames(reader)).toEqual([seedName]);
    });

    it('leaves the row with one pending update', async () => {
        const { plugin, store, saving } = await diffMarkedThenEditedWhileHeld();
        plugin.land();
        await saving;

        expect(await pendingCounts(store)).toEqual({ adds: 0, updates: 1, removes: 0 });
    });

    it('is stored by the next save, which leaves it clean', async () => {
        const { plugin, store, reader, saving } = await diffMarkedThenEditedWhileHeld();
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect(await storedNames(reader)).toEqual(['v1']);
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('settles clean when set back to the value the save sent', async () => {
        const { plugin, store, item, saving } = await diffMarkedThenEditedWhileHeld();
        item.name = seedName;
        plugin.land();
        await saving;

        expect(await store.hasChangesAsync()).toBe(false);
    });
});

describe('a diff row marked dirty before its save with no edit meanwhile', () => {
    it('is settled by that save', async () => {
        const { plugin, store, item } = await seededDiff();
        store.items.attachments.markDirty(item);
        const { saving } = await heldSave(plugin, store);
        plugin.land();
        await saving;

        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('stores an edit made before the save', async () => {
        const { plugin, store, reader, item } = await seededDiff();
        item.name = 'v1';
        store.items.attachments.markDirty(item);
        await saved(plugin, store);

        expect(await storedNames(reader)).toEqual(['v1']);
        expect(await store.hasChangesAsync()).toBe(false);
    });
});
