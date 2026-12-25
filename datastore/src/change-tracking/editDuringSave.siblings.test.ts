import { describe, expect, it } from '@jest/globals';
import {
    heldSave,
    seededProxy,
} from './editDuringSave.test.helpers';

describe('changes made while a save is held, beyond an edit (open defects)', () => {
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
