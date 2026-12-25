import { describe, expect, it } from '@jest/globals';
import { DataStore } from '../DataStore';
import {
    firstItem,
    heldAddCount,
    heldItemSchema,
    heldSave,
    identityItemSchema,
    openDiff,
    openImmutable,
    openWith,
    pendingCounts,
    saved,
    seedName,
    seedRow,
    storedNames,
} from './editDuringSave.test.helpers';

class IdentityImmutableStore extends DataStore {
    items = this.collection(identityItemSchema).immutable().create();
}

class IdentityDiffStore extends DataStore {
    items = this.collection(identityItemSchema).diff().create();
}

const immutableAddUpdatedWhileHeld = async () => {
    const opened = openImmutable();
    const item = firstItem(await opened.store.items.addAsync(seedRow()));
    const { saving } = await heldSave(opened.plugin, opened.store);
    const updated = opened.store.items.update(item, { name: 'v1' });

    return { ...opened, item, updated, saving };
};

const diffAddEditedWhileHeld = async () => {
    const opened = openDiff();
    const item = firstItem(await opened.store.items.addAsync(seedRow()));
    const { saving } = await heldSave(opened.plugin, opened.store);
    item.name = 'v1';

    return { ...opened, item, saving };
};

describe('an immutable update to a row whose add is held', () => {
    it('is not stored by the add that was held', async () => {
        const { plugin, reader, saving } = await immutableAddUpdatedWhileHeld();
        plugin.land();

        expect(await saving).toBe(true);
        expect(await storedNames(reader)).toEqual([seedName]);
    });

    it('leaves the row with one pending update', async () => {
        const { plugin, store, saving } = await immutableAddUpdatedWhileHeld();
        plugin.land();
        await saving;

        expect(await pendingCounts(store)).toEqual({ adds: 0, updates: 1, removes: 0 });
    });

    it('reports the stored value as previous on the next save', async () => {
        const { plugin, store, saving } = await immutableAddUpdatedWhileHeld();
        plugin.land();
        await saving;

        const [update] = (await store.previewChangesAsync()).get(heldItemSchema.id)?.updates ?? [];

        expect(update?.delta).toEqual({ name: 'v1' });
        expect(update?.previous).toEqual({ name: seedName });
    });

    it('is stored by the next save, which leaves it clean', async () => {
        const { plugin, store, reader, saving } = await immutableAddUpdatedWhileHeld();
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect(await storedNames(reader)).toEqual(['v1']);
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('can be updated again through any generation once the add lands', async () => {
        const { plugin, store, reader, item, updated, saving } = await immutableAddUpdatedWhileHeld();
        plugin.land();
        await saving;

        store.items.update(item, { nickname: 'n1' });
        store.items.update(updated, { tags: ['z'] });
        await saved(plugin, store);

        expect(await reader.items.toArrayAsync()).toEqual([{ ...seedRow(), name: 'v1', nickname: 'n1', tags: ['z'] }]);
    });

    it('keeps a second update made while the add is held', async () => {
        const { plugin, store, reader, updated, saving } = await immutableAddUpdatedWhileHeld();
        store.items.update(updated, { nickname: 'n1' });
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect(await reader.items.toArrayAsync()).toEqual([{ ...seedRow(), name: 'v1', nickname: 'n1' }]);
    });

    it('is added with its value by the next save when the held one fails', async () => {
        const { plugin, store, reader, saving } = await immutableAddUpdatedWhileHeld();
        plugin.refuse();

        expect(await saving).toBe(false);
        expect(await pendingCounts(store)).toEqual({ adds: 1, updates: 0, removes: 0 });

        await saved(plugin, store);

        expect(await storedNames(reader)).toEqual(['v1']);
    });

    it('is not added again by a second save held behind the first', async () => {
        const { plugin, store, reader, saving } = await immutableAddUpdatedWhileHeld();
        const second = await heldSave(plugin, store);

        expect(heldAddCount(plugin, 1, heldItemSchema.id)).toBe(0);

        plugin.land(0);
        plugin.land(0);

        expect(await saving).toBe(true);
        expect(await second.saving).toBe(true);

        await saved(plugin, store);

        expect(await storedNames(reader)).toEqual(['v1']);
    });

    it('settles clean when set back to the value the add sent', async () => {
        const { plugin, store, updated, saving } = await immutableAddUpdatedWhileHeld();
        store.items.update(updated, { name: seedName });
        plugin.land();
        await saving;

        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('pairs an identity-keyed add with its echo', async () => {
        const { plugin, store, reader } = openWith(held => new IdentityImmutableStore(held));
        const item = firstItem(await store.items.addAsync({ name: 'v0' }));
        const { saving } = await heldSave(plugin, store);
        store.items.update(item, { name: 'v1' });
        plugin.land();

        expect(await saving).toBe(true);

        await saved(plugin, store);

        expect((await reader.items.toArrayAsync()).map(row => row.name)).toEqual(['v1']);
        expect(await store.hasChangesAsync()).toBe(false);
    });
});

describe('an immutable add held with no update made meanwhile', () => {
    it('leaves nothing pending', async () => {
        const opened = openImmutable();
        await opened.store.items.addAsync(seedRow());
        const { saving } = await heldSave(opened.plugin, opened.store);
        opened.plugin.land();
        await saving;

        expect(await opened.store.hasChangesAsync()).toBe(false);
    });
});

describe('a diff-tracked edit to a row whose add is held', () => {
    it('keeps its value', async () => {
        const { plugin, item, saving } = await diffAddEditedWhileHeld();
        plugin.land();
        await saving;

        expect(item.name).toBe('v1');
    });

    it('is not stored by the add that was held', async () => {
        const { plugin, reader, saving } = await diffAddEditedWhileHeld();
        plugin.land();

        expect(await saving).toBe(true);
        expect(await storedNames(reader)).toEqual([seedName]);
    });

    it('leaves the row with one pending update', async () => {
        const { plugin, store, saving } = await diffAddEditedWhileHeld();
        plugin.land();
        await saving;

        expect(await pendingCounts(store)).toEqual({ adds: 0, updates: 1, removes: 0 });
    });

    it('reports the stored value as previous on the next save', async () => {
        const { plugin, store, saving } = await diffAddEditedWhileHeld();
        plugin.land();
        await saving;

        const [update] = (await store.previewChangesAsync()).get(heldItemSchema.id)?.updates ?? [];

        expect(update?.previous).toEqual(expect.objectContaining({ name: seedName }));
    });

    it('is stored by the next save, which leaves it clean', async () => {
        const { plugin, store, reader, saving } = await diffAddEditedWhileHeld();
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect(await storedNames(reader)).toEqual(['v1']);
        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('keeps a nested edit', async () => {
        const { plugin, store, reader, item, saving } = await diffAddEditedWhileHeld();
        item.address.city = 'Lyon';
        plugin.land();
        await saving;

        await saved(plugin, store);

        expect((await reader.items.toArrayAsync()).map(row => row.address.city)).toEqual(['Lyon']);
    });

    it('settles clean when set back to the value the add sent', async () => {
        const { plugin, store, item, saving } = await diffAddEditedWhileHeld();
        item.name = seedName;
        plugin.land();
        await saving;

        expect(await store.hasChangesAsync()).toBe(false);
    });

    it('is added with its value by the next save when the held one fails', async () => {
        const { plugin, store, reader, saving } = await diffAddEditedWhileHeld();
        plugin.refuse();

        expect(await saving).toBe(false);

        await saved(plugin, store);

        expect(await storedNames(reader)).toEqual(['v1']);
    });

    it('pairs an identity-keyed add with its echo', async () => {
        const { plugin, store, reader } = openWith(held => new IdentityDiffStore(held));
        const item = firstItem(await store.items.addAsync({ name: 'v0' }));
        const { saving } = await heldSave(plugin, store);
        item.name = 'v1';
        plugin.land();

        expect(await saving).toBe(true);
        expect(item.name).toBe('v1');

        await saved(plugin, store);

        expect((await reader.items.toArrayAsync()).map(row => row.name)).toEqual(['v1']);
        expect(await store.hasChangesAsync()).toBe(false);
    });
});

describe('a diff-tracked add held with no edit made meanwhile', () => {
    it('leaves nothing pending', async () => {
        const opened = openDiff();
        await opened.store.items.addAsync(seedRow());
        const { saving } = await heldSave(opened.plugin, opened.store);
        opened.plugin.land();
        await saving;

        expect(await opened.store.hasChangesAsync()).toBe(false);
    });
});
