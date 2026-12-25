import { describe, expect, it } from '@jest/globals';
import type { SubscriptionChanges } from '@routier/core/schema';
import {
    firstItem,
    heldItemSchema,
    HeldItemRoot,
    HeldItemStore,
    heldSave,
    openProxy,
    saved,
    seededDiff,
    seededImmutable,
    seededProxy,
    seedRow,
    storedNames,
    storedRows,
} from './editDuringSave.test.helpers';

const seededPair = async () => {
    const opened = await seededProxy();
    const other = firstItem(await opened.store.items.addAsync(seedRow('b')));
    await saved(opened.plugin, opened.store);

    return { ...opened, other };
};

const storedIds = async (reader: HeldItemStore) => (await storedRows(reader)).map(row => row.id).sort();

describe('changes made while a save is held, beyond an edit (open defects)', () => {
    it.failing('an add is stored by the next save (known defect #112)', async () => {
        const { plugin, store, reader, item } = await seededProxy();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        await store.items.addAsync(seedRow('b'));
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect(await storedIds(reader)).toEqual(['a', 'b']);
    });

    it.failing('a removal is stored by the next save (known defect #113)', async () => {
        const { plugin, store, reader, item, other } = await seededPair();
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        await store.items.removeAsync(other);
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect(await storedIds(reader)).toEqual(['a']);
    });

    it.failing('a removal the save did not send is not reported as removed (known defect #114)', async () => {
        const { plugin, store, item, other } = await seededPair();
        const messages: SubscriptionChanges<HeldItemRoot>[] = [];
        const subscription = heldItemSchema.createSubscription(undefined, plugin.databaseName);
        subscription.onMessage(changes => { messages.push(changes); });
        item.name = 'v1';
        const { saving } = await heldSave(plugin, store);
        await store.items.removeAsync(other);
        plugin.land();
        await saving;
        await new Promise(resolve => setTimeout(resolve, 30));
        subscription[Symbol.dispose]();

        expect(messages.length).toBeGreaterThan(0);
        expect(messages.flatMap(message => message.removals.map(row => row.id))).toEqual([]);
    });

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
