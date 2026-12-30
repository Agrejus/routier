import { describe, expect, it } from '@jest/globals';
import { heldSave, saved, seededProxy, storedNames } from './editDuringSave.test.helpers';

const twoSavesHeld = async () => {
    const opened = await seededProxy();
    const { plugin, store, item } = opened;
    item.name = 'v1';
    const first = await heldSave(plugin, store);
    item.name = 'v2';
    const second = await heldSave(plugin, store);

    return { ...opened, first: first.saving, second: second.saving };
};

describe('two saves of one entity held at once', () => {
    it('settle clean on the newer value when they land in order', async () => {
        const { plugin, store, reader, item, first, second } = await twoSavesHeld();

        plugin.land(0);
        await first;
        plugin.land(0);
        await second;

        expect(item.name).toBe('v2');
        expect(await store.hasChangesAsync()).toBe(false);
        expect(await storedNames(reader)).toEqual(['v2']);
    });

    it('keep the newer value dirty when the older save lands last', async () => {
        const { plugin, store, item, first, second } = await twoSavesHeld();

        plugin.land(1);
        await second;
        plugin.land(0);
        await first;

        expect(item.name).toBe('v2');
        expect(await store.hasChangesAsync()).toBe(true);
    });

    it('store the newer value on the next save after landing out of order', async () => {
        const { plugin, store, reader, first, second } = await twoSavesHeld();
        plugin.land(1);
        await second;
        plugin.land(0);
        await first;

        await saved(plugin, store);

        expect(await storedNames(reader)).toEqual(['v2']);
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('settle clean when the older save fails and the newer one lands', async () => {
        const { plugin, store, reader, item, first, second } = await twoSavesHeld();

        plugin.refuse(0);
        expect(await first).toBe(false);
        plugin.land(0);
        await second;

        expect(item.name).toBe('v2');
        expect(await store.hasChangesAsync()).toBe(false);
        expect(await storedNames(reader)).toEqual(['v2']);
    });

    it('keep the newer value dirty when the newer save fails and the older one lands', async () => {
        const { plugin, store, item, first, second } = await twoSavesHeld();

        plugin.refuse(1);
        expect(await second).toBe(false);
        plugin.land(0);
        await first;

        expect(item.name).toBe('v2');
        expect(await store.hasChangesAsync()).toBe(true);
    });
});
