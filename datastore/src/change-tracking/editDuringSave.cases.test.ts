import { describe, expect, it } from '@jest/globals';
import { firstItem, heldItemSchema, HeldItemStore, heldSave, saved, seededProxy, seedName, seedRow, storedNames, storedRows } from './editDuringSave.test.helpers';

const pendingUpdates = async (store: HeldItemStore) => (await store.previewChangesAsync()).get(heldItemSchema.id)?.updates ?? [];

describe('an edit made while a save is held', () => {
    it('keeps the later value once the save lands', async () => {
        const { plugin, store, item } = await seededProxy();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        item.name = 'v2';

        plugin.land();

        expect(await saving).toBe(true);
        expect(item.name).toBe('v2');
    });

    it('leaves the store with changes once the save lands', async () => {
        const { plugin, store, item } = await seededProxy();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        item.name = 'v2';
        plugin.land();
        await saving;

        expect(await store.hasChangesAsync()).toBe(true);
    });

    it('stores the value the save sent', async () => {
        const { plugin, store, reader, item } = await seededProxy();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        item.name = 'v2';
        plugin.land();
        await saving;

        expect(await storedNames(reader)).toEqual(['v1']);
    });

    it('is stored by the next save', async () => {
        const { plugin, store, reader, item } = await seededProxy();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        item.name = 'v2';
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect(await storedNames(reader)).toEqual(['v2']);
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('reports the stored value as previous on the next save', async () => {
        const { plugin, store, item } = await seededProxy();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        item.name = 'v2';
        plugin.land();
        await saving;

        const [update] = await pendingUpdates(store);

        expect(update?.delta).toEqual({ name: 'v2' });
        expect(update?.previous).toEqual({ name: 'v1' });
    });

    it('survives a re-read of the stored row', async () => {
        const { plugin, store, item } = await seededProxy();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        item.name = 'v2';
        plugin.land();
        await saving;

        await store.items.toArrayAsync();

        expect(item.name).toBe('v2');
        expect(await store.hasChangesAsync()).toBe(true);
    });

    it('is kept when the save fails, and stored by the next save', async () => {
        const { plugin, store, reader, item } = await seededProxy();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        item.name = 'v2';

        plugin.refuse();

        expect(await saving).toBe(false);
        expect(item.name).toBe('v2');
        await saved(plugin, store);
        expect(await storedNames(reader)).toEqual(['v2']);
    });

    it('settles clean when set back to the value the save sent', async () => {
        const { plugin, store, reader, item } = await seededProxy();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        item.name = 'v2';
        item.name = 'v1';
        plugin.land();
        await saving;

        expect(item.name).toBe('v1');
        expect(await store.hasChangesAsync()).toBe(false);
        expect(await storedNames(reader)).toEqual(['v1']);
    });

    it('stays dirty when set back to the value from before the save', async () => {
        const { plugin, store, reader, item } = await seededProxy();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        item.name = seedName;
        plugin.land();
        await saving;

        expect(item.name).toBe(seedName);
        expect(await store.hasChangesAsync()).toBe(true);
        await saved(plugin, store);
        expect(await storedNames(reader)).toEqual([seedName]);
    });

    it('keeps an edit to a property the save did not send', async () => {
        const { plugin, store, reader, item } = await seededProxy();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        item.nickname = 'later';
        plugin.land();
        await saving;

        expect(item.name).toBe('v1');
        expect(item.nickname).toBe('later');
        await saved(plugin, store);
        expect((await storedRows(reader)).map(row => [row.name, row.nickname])).toEqual([['v1', 'later']]);
    });

    it('keeps an edit to an entity the save did not include', async () => {
        const { plugin, store, reader, item } = await seededProxy();
        const other = firstItem(await store.items.addAsync(seedRow('b')));
        await saved(plugin, store);
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        other.name = 'b1';
        plugin.land();
        await saving;

        expect(other.name).toBe('b1');
        await saved(plugin, store);
        expect((await storedNames(reader)).sort()).toEqual(['b1', 'v1']);
    });

    it('is kept when changes are previewed while the save is held', async () => {
        const { plugin, store, reader, item } = await seededProxy();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        item.name = 'v2';
        await store.previewChangesAsync();
        plugin.land();
        await saving;

        expect(item.name).toBe('v2');
        await saved(plugin, store);
        expect(await storedNames(reader)).toEqual(['v2']);
    });

    it('leaves a save with no edit in flight clean, as before', async () => {
        const { plugin, store, item } = await seededProxy();
        item.name = 'v1';

        await saved(plugin, store);

        expect(item.name).toBe('v1');
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('stays dirty after a markDirty save edited in flight', async () => {
        const { plugin, store, reader, item } = await seededProxy();
        store.items.attachments.markDirty(item);
        const { saving } = await heldSave(plugin, store);
        item.name = 'v1';
        plugin.land();
        await saving;

        expect(item.name).toBe('v1');
        await saved(plugin, store);
        expect(await storedNames(reader)).toEqual(['v1']);
    });
});
