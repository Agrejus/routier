import { afterEach, describe, expect, it } from '@jest/globals';
import { s } from '@routier/core/schema';
import { uuid } from '@routier/core/utilities';
import { MemoryPlugin } from '@routier/memory-plugin';
import { DataStore } from '../DataStore';

const itemSchema = s.define('removedItems', { id: s.string().key(), name: s.string() }).compile();

class ItemStore extends DataStore {
    items = this.collection(itemSchema).proxy().create();
}

const stores: ItemStore[] = [];

const storeOver = (plugin: MemoryPlugin) => {
    const store = new ItemStore(plugin);
    stores.push(store);
    return store;
};

afterEach(() => {
    for (const store of stores.splice(0)) {
        store[Symbol.dispose]();
    }
});

const savedThenRemoved = async () => {
    const plugin = new MemoryPlugin(`removed-${uuid(8)}`);
    const store = storeOver(plugin);
    const [item] = await store.items.addAsync({ id: 'a', name: 'first' });
    await store.saveChangesAsync();
    await store.items.removeAsync(...(item === undefined ? [] : [item]));
    await store.saveChangesAsync();
    return { plugin, store, item };
};

describe('an entity whose removal was saved', () => {
    it('is no longer attached', async () => {
        const { store, item } = await savedThenRemoved();

        expect(item !== undefined && store.items.attachments.has(item)).toBe(false);
    });

    it('stays deleted when the old reference is edited and saved', async () => {
        const { plugin, store, item } = await savedThenRemoved();

        if (item !== undefined) {
            item.name = 'ghost';
        }
        await store.saveChangesAsync();

        expect(await storeOver(plugin).items.toArrayAsync()).toEqual([]);
    });
});
