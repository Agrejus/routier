import { describe, expect, it } from '@jest/globals';
import { DataStore } from '../DataStore';
import {
    firstItem,
    heldAddCount,
    heldItemSchema,
    heldSave,
    identityItemSchema,
    openProxy,
    openWith,
    pendingCounts,
    saved,
    seedRow,
    storedIds,
} from './editDuringSave.test.helpers';

class IdentityProxyStore extends DataStore {
    items = this.collection(identityItemSchema).proxy().create();
}

const secondSaveWhileAddHeld = async () => {
    const opened = openProxy();
    await opened.store.items.addAsync(seedRow('b'));
    const first = await heldSave(opened.plugin, opened.store);
    const second = await heldSave(opened.plugin, opened.store);

    return { ...opened, first: first.saving, second: second.saving };
};

describe('a second save started while an add is held', () => {
    it('does not send the add again', async () => {
        const { plugin } = await secondSaveWhileAddHeld();

        expect(heldAddCount(plugin, 0, heldItemSchema.id)).toBe(1);
        expect(heldAddCount(plugin, 1, heldItemSchema.id)).toBe(0);
    });

    it('stores the add once when both land in order', async () => {
        const { plugin, store, reader, first, second } = await secondSaveWhileAddHeld();
        plugin.land(0);
        plugin.land(0);

        expect(await first).toBe(true);
        expect(await second).toBe(true);
        expect(await storedIds(reader)).toEqual(['b']);
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('stores the add once when both land out of order', async () => {
        const { plugin, store, reader, first, second } = await secondSaveWhileAddHeld();
        plugin.land(1);
        plugin.land(0);

        expect(await second).toBe(true);
        expect(await first).toBe(true);
        expect(await storedIds(reader)).toEqual(['b']);
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('leaves the add pending when the first save fails', async () => {
        const { plugin, store, reader, first, second } = await secondSaveWhileAddHeld();
        plugin.land(1);
        plugin.refuse(0);

        expect(await second).toBe(true);
        expect(await first).toBe(false);
        expect(await pendingCounts(store)).toEqual({ adds: 1, updates: 0, removes: 0 });

        await saved(plugin, store);

        expect(await storedIds(reader)).toEqual(['b']);
    });

    it('sends an add made after the first save started', async () => {
        const opened = openProxy();
        await opened.store.items.addAsync(seedRow('b'));
        await heldSave(opened.plugin, opened.store);
        await opened.store.items.addAsync(seedRow('c'));
        await heldSave(opened.plugin, opened.store);

        expect(heldAddCount(opened.plugin, 1, heldItemSchema.id)).toBe(1);
    });

    it('still shows the add in a preview made before the save', async () => {
        const opened = openProxy();
        await opened.store.items.addAsync(seedRow('b'));
        await opened.store.previewChangesAsync();
        await heldSave(opened.plugin, opened.store);

        expect(heldAddCount(opened.plugin, 0, heldItemSchema.id)).toBe(1);
    });

    it('pairs an identity-keyed add edited while held with its echo', async () => {
        const { plugin, store, reader } = openWith(held => new IdentityProxyStore(held));
        const item = firstItem(await store.items.addAsync({ name: 'v0' }));
        const first = await heldSave(plugin, store);
        item.name = 'v1';
        const second = await heldSave(plugin, store);
        plugin.land(0);
        plugin.land(0);

        expect(await first.saving).toBe(true);
        expect(await second.saving).toBe(true);

        await saved(plugin, store);

        expect((await reader.items.toArrayAsync()).map(row => row.name)).toEqual(['v1']);
        expect(await store.hasChangesAsync()).toBe(false);
    });
});
