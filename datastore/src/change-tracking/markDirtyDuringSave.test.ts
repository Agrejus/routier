import { describe, expect, it } from '@jest/globals';
import { heldItemSchema, heldSave, pendingCounts, saved, seededPair, seededProxy } from './editDuringSave.test.helpers';

const markedWhileHeld = async () => {
    const opened = await seededProxy();
    opened.item.name = 'v1';
    const { saving } = await heldSave(opened.plugin, opened.store);
    opened.store.items.attachments.markDirty(opened.item);

    return { ...opened, saving };
};

const landed = async (plugin: { land: (index?: number) => void }, saving: Promise<boolean>) => {
    plugin.land();

    return saving;
};

describe('a markDirty() call made while a save is held', () => {
    it('leaves the entity to save again', async () => {
        const { plugin, store, saving } = await markedWhileHeld();
        await landed(plugin, saving);

        expect(await store.hasChangesAsync()).toBe(true);
    });

    it('is sent by the next save as marked dirty', async () => {
        const { plugin, store, saving } = await markedWhileHeld();
        await landed(plugin, saving);

        const [update] = (await store.previewChangesAsync()).get(heldItemSchema.id)?.updates ?? [];

        expect(await pendingCounts(store)).toEqual({ adds: 0, updates: 1, removes: 0 });
        expect(update?.changeType).toBe('markedDirty');
    });

    it('is settled by the next save', async () => {
        const { plugin, store, saving } = await markedWhileHeld();
        await landed(plugin, saving);

        await saved(plugin, store);

        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('stays when the held save fails', async () => {
        const { plugin, store, saving } = await markedWhileHeld();
        plugin.refuse();

        expect(await saving).toBe(false);
        expect(await store.hasChangesAsync()).toBe(true);

        await saved(plugin, store);

        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('is settled by a second held save that lands after the first', async () => {
        const { plugin, store, saving } = await markedWhileHeld();
        const second = await heldSave(plugin, store);

        plugin.land(0);
        await saving;

        expect(await store.hasChangesAsync()).toBe(true);

        plugin.land(0);
        await second.saving;

        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('is settled by a second held save that lands before the first', async () => {
        const { plugin, store, saving } = await markedWhileHeld();
        const second = await heldSave(plugin, store);

        plugin.land(1);
        await second.saving;
        plugin.land(0);
        await saving;

        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('leaves an entity marked before the save to save again', async () => {
        const { plugin, store, item } = await seededProxy();
        store.items.attachments.markDirty(item);
        const { saving } = await heldSave(plugin, store);
        store.items.attachments.markDirty(item);
        await landed(plugin, saving);

        expect(await store.hasChangesAsync()).toBe(true);
    });

    it('leaves another entity marked dirty', async () => {
        const { plugin, store, item, other } = await seededPair();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        store.items.attachments.markDirty(other);
        await landed(plugin, saving);

        expect(await pendingCounts(store)).toEqual({ adds: 0, updates: 1, removes: 0 });
    });
});

describe('an entity marked dirty before a held save and not after', () => {
    it('settles clean', async () => {
        const { plugin, store, item } = await seededProxy();
        store.items.attachments.markDirty(item);
        const { saving } = await heldSave(plugin, store);
        await landed(plugin, saving);

        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('settles clean twice in a row', async () => {
        const { plugin, store, item } = await seededProxy();
        store.items.attachments.markDirty(item);
        await saved(plugin, store);
        store.items.attachments.markDirty(item);
        await saved(plugin, store);

        expect(await store.hasChangesAsync()).toBe(false);
    });
});
