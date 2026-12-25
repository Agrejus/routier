import { describe, expect, it } from '@jest/globals';
import { heldSave, heldTags, saved, seededProxy, seedRow } from './editDuringSave.test.helpers';

const taggedWhileHeld = async () => {
    const opened = await seededProxy();
    await opened.store.items.tag('before').addAsync(seedRow('b'));
    const { saving } = await heldSave(opened.plugin, opened.store);
    await opened.store.items.tag('during').addAsync(seedRow('c'));

    return { ...opened, saving };
};

describe('a tag given to a change made while a save is held', () => {
    it('is sent with the next save', async () => {
        const { plugin, store, saving } = await taggedWhileHeld();
        plugin.land();
        await saving;

        await heldSave(plugin, store);

        expect(heldTags(plugin, 0)).toEqual(['during']);
    });

    it('is not sent with the save that was held', async () => {
        const { plugin } = await taggedWhileHeld();

        expect(heldTags(plugin, 0)).toEqual(['before']);
    });
});

describe('a tag given before a save', () => {
    it('is not sent again once the save lands', async () => {
        const { plugin, store, item, saving } = await taggedWhileHeld();
        plugin.land();
        await saving;
        await saved(plugin, store);
        item.name = 'v1';

        await heldSave(plugin, store);

        expect(heldTags(plugin, 0)).toEqual([]);
    });

    it('is sent again when the save fails', async () => {
        const { plugin, store, saving } = await taggedWhileHeld();
        plugin.refuse();
        await saving;

        await heldSave(plugin, store);

        expect(heldTags(plugin, 0)).toEqual(['before', 'during']);
    });
});
