import { afterEach, describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { s } from '@routier/core/schema';
import { DataStore } from '@routier/datastore';
import { FileSystemPlugin } from '../FileSystemPlugin';

const itemSchema = s.define('sharedRegistry', { id: s.string().key(), name: s.string() }).compile();

class ItemStore extends DataStore {
    items = this.collection(itemSchema).proxy().create();
}

const roots: string[] = [];

const newRoot = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'routier-shared-registry-'));
    roots.push(root);
    return root;
};

afterEach(() => {
    for (const root of roots.splice(0)) {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

const saveOne = async (root: string, id: string) => {
    const store = new ItemStore(new FileSystemPlugin(root, 'db'));
    await store.items.addAsync({ id, name: id });
    await store.saveChangesAsync();
    store[Symbol.dispose]();
};

describe('FileSystemPlugin shared registry', () => {
    it('keeps every row when stores over one database save at the same time', async () => {
        const root = newRoot();
        const ids = ['a', 'b', 'c', 'd', 'e'];

        await Promise.all(ids.map(id => saveOne(root, id)));

        const reopened = new ItemStore(new FileSystemPlugin(root, 'db'));
        expect(await reopened.items.countAsync()).toBe(ids.length);
        reopened[Symbol.dispose]();
    });
});
