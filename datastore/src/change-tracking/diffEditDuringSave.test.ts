import { describe, expect, it } from '@jest/globals';
import { heldItemSchema, heldSave, saved, seededDiff, storedNames, storedRows } from './editDuringSave.test.helpers';

const editedWhileHeld = async () => {
    const opened = await seededDiff();
    opened.item.name = 'v1';
    const { saving } = await heldSave(opened.plugin, opened.store);
    opened.item.name = 'v2';

    return { ...opened, saving };
};

const landed = async (plugin: { land: (index?: number) => void }, saving: Promise<boolean>) => {
    plugin.land();

    return saving;
};

describe('a diff-tracked edit made while a save is held', () => {
    it('keeps its value', async () => {
        const { plugin, item, saving } = await editedWhileHeld();
        await landed(plugin, saving);

        expect(item.name).toBe('v2');
    });

    it('is not stored by the save that was held', async () => {
        const { plugin, reader, saving } = await editedWhileHeld();

        expect(await landed(plugin, saving)).toBe(true);
        expect(await storedNames(reader)).toEqual(['v1']);
    });

    it('leaves the store with changes', async () => {
        const { plugin, store, saving } = await editedWhileHeld();
        await landed(plugin, saving);

        expect(await store.hasChangesAsync()).toBe(true);
    });

    it('reports the stored value as previous on the next save', async () => {
        const { plugin, store, saving } = await editedWhileHeld();
        await landed(plugin, saving);

        const [update] = (await store.previewChangesAsync()).get(heldItemSchema.id)?.updates ?? [];

        expect(update?.entity).toMatchObject({ name: 'v2' });
        expect(update?.previous).toMatchObject({ name: 'v1' });
    });

    it('is stored by the next save, which leaves it clean', async () => {
        const { plugin, store, reader, saving } = await editedWhileHeld();
        await landed(plugin, saving);

        await saved(plugin, store);

        expect(await storedNames(reader)).toEqual(['v2']);
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('is stored by the next save when the held one fails', async () => {
        const { plugin, store, reader, item, saving } = await editedWhileHeld();
        plugin.refuse();

        expect(await saving).toBe(false);
        expect(item.name).toBe('v2');

        await saved(plugin, store);

        expect(await storedNames(reader)).toEqual(['v2']);
    });

    it('settles clean on the newer value when a second held save lands after the first', async () => {
        const { plugin, store, reader, item, saving } = await editedWhileHeld();
        const second = await heldSave(plugin, store);

        plugin.land(0);
        await saving;
        plugin.land(0);
        await second.saving;

        expect(item.name).toBe('v2');
        expect(await store.hasChangesAsync()).toBe(false);
        expect(await storedNames(reader)).toEqual(['v2']);
    });

    it('stays dirty on the newer value when the older save lands last', async () => {
        const { plugin, store, item, saving } = await editedWhileHeld();
        const second = await heldSave(plugin, store);

        plugin.land(1);
        await second.saving;
        plugin.land(0);
        await saving;

        expect(item.name).toBe('v2');
        expect(await store.hasChangesAsync()).toBe(true);
    });

    it('settles clean when set back to the value the save sent', async () => {
        const { plugin, store, item, saving } = await editedWhileHeld();
        item.name = 'v1';
        await landed(plugin, saving);

        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('keeps a value set back to the one from before the save', async () => {
        const { plugin, store, reader, item, saving } = await editedWhileHeld();
        item.name = 'v0';
        await landed(plugin, saving);

        expect(item.name).toBe('v0');

        await saved(plugin, store);

        expect(await storedNames(reader)).toEqual(['v0']);
    });
});

describe('a diff-tracked edit of another property while a save is held', () => {
    const heldWithName = async () => {
        const opened = await seededDiff();
        opened.item.name = 'v1';
        const { saving } = await heldSave(opened.plugin, opened.store);

        return { ...opened, saving };
    };

    it('keeps a plain property and the stored value the save sent', async () => {
        const { plugin, store, reader, item, saving } = await heldWithName();
        item.nickname = 'later';
        await landed(plugin, saving);

        expect(item).toMatchObject({ name: 'v1', nickname: 'later' });

        await saved(plugin, store);

        expect(await storedRows(reader)).toMatchObject([{ name: 'v1', nickname: 'later' }]);
    });

    it('keeps a nested property', async () => {
        const { plugin, store, reader, item, saving } = await heldWithName();
        item.address.city = 'Lyon';
        await landed(plugin, saving);

        expect(item.address).toEqual({ city: 'Lyon', zip: '75001' });

        await saved(plugin, store);

        expect((await storedRows(reader))[0]?.address).toEqual({ city: 'Lyon', zip: '75001' });
    });

    it('keeps an array push', async () => {
        const { plugin, store, reader, item, saving } = await heldWithName();
        item.tags.push('z');
        await landed(plugin, saving);

        expect(item.tags).toEqual(['x', 'y', 'z']);

        await saved(plugin, store);

        expect((await storedRows(reader))[0]?.tags).toEqual(['x', 'y', 'z']);
    });
});

describe('a diff-tracked save held with no edit made meanwhile', () => {
    it('lands clean on the value it sent', async () => {
        const { plugin, store, item } = await seededDiff();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        await landed(plugin, saving);

        expect(item.name).toBe('v1');
        expect(await store.hasChangesAsync()).toBe(false);
    });
});
