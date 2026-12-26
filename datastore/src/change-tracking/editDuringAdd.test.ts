import { describe, expect, it } from '@jest/globals';
import { firstItem, heldItemSchema, heldSave, openProxy, pendingCounts, saved, seedName, seedRow, storedNames, storedRows } from './editDuringSave.test.helpers';

const heldAdd = async () => {
    const opened = openProxy();
    const item = firstItem(await opened.store.items.addAsync(seedRow()));
    const { saving } = await heldSave(opened.plugin, opened.store);

    return { ...opened, item, saving };
};

const editedWhileAddHeld = async () => {
    const opened = await heldAdd();
    opened.item.name = 'v1';

    return opened;
};

const landed = async (plugin: { land: (index?: number) => void }, saving: Promise<boolean>) => {
    plugin.land();

    return saving;
};

describe('an edit to a row whose add is held', () => {
    it('keeps its value', async () => {
        const { plugin, item, saving } = await editedWhileAddHeld();
        await landed(plugin, saving);

        expect(item.name).toBe('v1');
    });

    it('is not stored by the add that was held', async () => {
        const { plugin, reader, saving } = await editedWhileAddHeld();

        expect(await landed(plugin, saving)).toBe(true);
        expect(await storedNames(reader)).toEqual([seedName]);
    });

    it('leaves the row with one pending update', async () => {
        const { plugin, store, saving } = await editedWhileAddHeld();
        await landed(plugin, saving);

        expect(await pendingCounts(store)).toEqual({ adds: 0, updates: 1, removes: 0 });
    });

    it('reports the stored value as previous on the next save', async () => {
        const { plugin, store, saving } = await editedWhileAddHeld();
        await landed(plugin, saving);

        const [update] = (await store.previewChangesAsync()).get(heldItemSchema.id)?.updates ?? [];

        expect(update?.delta).toEqual({ name: 'v1' });
        expect(update?.previous).toEqual({ name: seedName });
    });

    it('is stored by the next save, which leaves it clean', async () => {
        const { plugin, store, reader, saving } = await editedWhileAddHeld();
        await landed(plugin, saving);

        await saved(plugin, store);

        expect(await storedNames(reader)).toEqual(['v1']);
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('is added with its value by the next save when the held one fails', async () => {
        const { plugin, store, reader, item, saving } = await editedWhileAddHeld();
        plugin.refuse();

        expect(await saving).toBe(false);
        expect(item.name).toBe('v1');
        expect(await pendingCounts(store)).toEqual({ adds: 1, updates: 0, removes: 0 });

        await saved(plugin, store);

        expect(await storedNames(reader)).toEqual(['v1']);
    });

    it('settles clean when set back to the value the add sent', async () => {
        const { plugin, store, item, saving } = await editedWhileAddHeld();
        item.name = seedName;
        await landed(plugin, saving);

        expect(item.name).toBe(seedName);
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('keeps a nested property', async () => {
        const { plugin, store, reader, item, saving } = await heldAdd();
        item.address.city = 'Lyon';
        await landed(plugin, saving);

        expect(item.address).toEqual({ city: 'Lyon', zip: '75001' });

        await saved(plugin, store);

        expect((await storedRows(reader))[0]?.address).toEqual({ city: 'Lyon', zip: '75001' });
    });

    it('keeps an array push', async () => {
        const { plugin, store, reader, item, saving } = await heldAdd();
        item.tags.push('z');
        await landed(plugin, saving);

        expect(item.tags).toEqual(['x', 'y', 'z']);

        await saved(plugin, store);

        expect((await storedRows(reader))[0]?.tags).toEqual(['x', 'y', 'z']);
    });
});

describe('an add edited before it was held', () => {
    const editedBeforeHeld = async () => {
        const opened = openProxy();
        const item = firstItem(await opened.store.items.addAsync(seedRow()));
        item.name = 'v1';
        const { saving } = await heldSave(opened.plugin, opened.store);

        return { ...opened, item, saving };
    };

    it('lands clean when nothing changed after', async () => {
        const { plugin, store, reader, item, saving } = await editedBeforeHeld();
        await landed(plugin, saving);

        expect(item.name).toBe('v1');
        expect(await store.hasChangesAsync()).toBe(false);
        expect(await storedNames(reader)).toEqual(['v1']);
    });

    it('keeps only the property changed after', async () => {
        const { plugin, store, item, saving } = await editedBeforeHeld();
        item.nickname = 'later';
        await landed(plugin, saving);

        const [update] = (await store.previewChangesAsync()).get(heldItemSchema.id)?.updates ?? [];

        expect(update?.delta).toEqual({ nickname: 'later' });
    });

    it('keeps a second change to the same property', async () => {
        const { plugin, store, reader, item, saving } = await editedBeforeHeld();
        item.name = 'v2';
        await landed(plugin, saving);

        expect(item.name).toBe('v2');

        await saved(plugin, store);

        expect(await storedNames(reader)).toEqual(['v2']);
    });
});

describe('an add held with no edit made meanwhile', () => {
    it('lands clean', async () => {
        const { plugin, store, item, saving } = await heldAdd();
        await landed(plugin, saving);

        expect(item.name).toBe(seedName);
        expect(await store.hasChangesAsync()).toBe(false);
    });
});
