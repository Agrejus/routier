import { describe, expect, it } from '@jest/globals';
import {
    firstItem,
    heldSave,
    openProxy,
    saved,
    seededDiff,
    seededImmutable,
    seededProxy,
    seedRow,
    storedNames,
} from './editDuringSave.test.helpers';

describe('changes made while a save is held, beyond an edit (open defects)', () => {
    it.failing('an immutable update is stored by the next save (known defect #115)', async () => {
        const { plugin, store, reader, item } = await seededImmutable();
        store.items.update(item, { name: 'v1' });
        const { saving } = await heldSave(plugin, store);
        store.items.update(item, { name: 'v2' });
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect(await storedNames(reader)).toEqual(['v2']);
    });

    it.failing('a diff-tracked edit keeps its value (known defect #116)', async () => {
        const { plugin, store, item } = await seededDiff();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        item.name = 'v2';
        plugin.land();
        await saving;

        expect(item.name).toBe('v2');
    });

    it.failing('an edit to a row whose add is held keeps its value (known defect #117)', async () => {
        const { plugin, store } = openProxy();
        const item = firstItem(await store.items.addAsync(seedRow()));
        const { saving } = await heldSave(plugin, store);
        item.name = 'v1';
        plugin.land();
        await saving;

        expect(item.name).toBe('v1');
    });

    it.failing('a markDirty() call leaves the entity to save again (known defect #118)', async () => {
        const { plugin, store, item } = await seededProxy();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        store.items.attachments.markDirty(item);
        plugin.land();
        await saving;

        expect(await store.hasChangesAsync()).toBe(true);
    });
});
