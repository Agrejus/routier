import { describe, expect, it } from '@jest/globals';
import type { SubscriptionChanges } from '@routier/core/schema';
import {
    firstItem,
    heldItemSchema,
    HeldItemRoot,
    heldSave,
    pendingCounts,
    saved,
    seededPair,
    seedRow,
    storedIds,
} from './editDuringSave.test.helpers';

const removedWhileHeld = async () => {
    const opened = await seededPair();
    opened.item.name = 'v1';
    const { saving } = await heldSave(opened.plugin, opened.store);
    await opened.store.items.removeAsync(opened.other);

    return { ...opened, saving };
};

const watchRemovals = (databaseName: string) => {
    const messages: SubscriptionChanges<HeldItemRoot>[] = [];
    const subscription = heldItemSchema.createSubscription(undefined, databaseName);
    subscription.onMessage(changes => { messages.push(changes); });

    return async () => {
        await new Promise(resolve => setTimeout(resolve, 30));
        subscription[Symbol.dispose]();

        return { count: messages.length, removedIds: messages.flatMap(message => message.removals.map(row => row.id)) };
    };
};

describe('a removal made while a save is held', () => {
    it('is stored by the next save', async () => {
        const { plugin, store, reader, saving } = await removedWhileHeld();
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect(await storedIds(reader)).toEqual(['a']);
    });

    it('is not stored by the save that was held', async () => {
        const { plugin, reader, saving } = await removedWhileHeld();
        plugin.land();

        expect(await saving).toBe(true);
        expect(await storedIds(reader)).toEqual(['a', 'b']);
    });

    it('stays pending and attached once the save lands', async () => {
        const { plugin, store, other, saving } = await removedWhileHeld();
        plugin.land();
        await saving;

        expect(await pendingCounts(store)).toEqual({ adds: 0, updates: 0, removes: 1 });
        expect(store.items.attachments.has(other)).toBe(true);
    });

    it('detaches the row and leaves nothing pending after the next save', async () => {
        const { plugin, store, other, saving } = await removedWhileHeld();
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect(store.items.attachments.has(other)).toBe(false);
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('stays pending with the held edit when the save fails', async () => {
        const { plugin, store, reader, saving } = await removedWhileHeld();
        plugin.refuse();

        expect(await saving).toBe(false);
        expect(await pendingCounts(store)).toEqual({ adds: 0, updates: 1, removes: 1 });

        await saved(plugin, store);

        expect(await storedIds(reader)).toEqual(['a']);
    });

    it('is stored once by a second save held behind the first, landing in order', async () => {
        const { plugin, store, reader, saving } = await removedWhileHeld();
        const second = await heldSave(plugin, store);

        plugin.land(0);
        await saving;
        plugin.land(0);

        expect(await second.saving).toBe(true);
        expect(await storedIds(reader)).toEqual(['a']);
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('is stored once by a second save held behind the first, landing out of order', async () => {
        const { plugin, store, reader, saving } = await removedWhileHeld();
        const second = await heldSave(plugin, store);

        plugin.land(1);
        await second.saving;
        plugin.land(0);

        expect(await saving).toBe(true);
        expect(await storedIds(reader)).toEqual(['a']);
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('leaves a removal the held save sent settled and the later one pending', async () => {
        const { plugin, store, reader, other } = await seededPair();
        const third = firstItem(await store.items.addAsync(seedRow('c')));
        await saved(plugin, store);
        await store.items.removeAsync(other);
        const { saving } = await heldSave(plugin, store);
        await store.items.removeAsync(third);
        plugin.land();
        await saving;

        expect(await storedIds(reader)).toEqual(['a', 'c']);
        expect(store.items.attachments.has(other)).toBe(false);
        expect(await pendingCounts(store)).toEqual({ adds: 0, updates: 0, removes: 1 });

        await saved(plugin, store);

        expect(await storedIds(reader)).toEqual(['a']);
    });

    it('removes the row the held save was updating', async () => {
        const { plugin, store, reader, item } = await seededPair();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        await store.items.removeAsync(item);
        plugin.land();
        await saving;

        expect((await reader.items.toArrayAsync()).find(row => row.id === 'a')?.name).toBe('v1');

        await saved(plugin, store);

        expect(await storedIds(reader)).toEqual(['b']);
        expect(await store.hasChangesAsync()).toBe(false);
    });
});

describe('subscribers of a save held while a row is removed', () => {
    it('are not told the row the save did not send was removed', async () => {
        const { plugin, store, item, other } = await seededPair();
        const watched = watchRemovals(plugin.databaseName);
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        await store.items.removeAsync(other);
        plugin.land();
        await saving;

        const { count, removedIds } = await watched();

        expect(count).toBeGreaterThan(0);
        expect(removedIds).toEqual([]);
    });

    it('are told the row was removed by the save that sends it', async () => {
        const { plugin, store, item, other } = await seededPair();
        const watched = watchRemovals(plugin.databaseName);
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        await store.items.removeAsync(other);
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect((await watched()).removedIds).toEqual(['b']);
    });

    it('are told of a removal the save sent', async () => {
        const { plugin, store, other } = await seededPair();
        const watched = watchRemovals(plugin.databaseName);
        await store.items.removeAsync(other);

        await saved(plugin, store);

        expect((await watched()).removedIds).toEqual(['b']);
    });
});
