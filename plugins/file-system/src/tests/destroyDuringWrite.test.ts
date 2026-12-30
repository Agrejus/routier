import { afterEach, describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { s } from '@routier/core/schema';
import { DataStore } from '@routier/datastore';
import { FileSystemPlugin } from '../FileSystemPlugin';

const itemSchema = s.define('destroyDuringWrite', { id: s.string().key(), name: s.string() }).compile();

class ItemStore extends DataStore {
    items = this.collection(itemSchema).proxy().create();
}

const roots: string[] = [];

const newRoot = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'routier-destroy-during-write-'));
    roots.push(root);
    return root;
};

afterEach(() => {
    for (const root of roots.splice(0)) {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

describe('FileSystemPlugin.destroy with a save in flight', () => {
    it('removes the database once the save settles', async () => {
        const root = newRoot();
        const store = new ItemStore(new FileSystemPlugin(root, 'db'));
        await store.items.addAsync({ id: 'a', name: 'first' });
        const saving = store.saveChangesAsync().then(() => 'saved', () => 'failed');

        await store.destroyAsync();
        await saving;

        const reopened = new ItemStore(new FileSystemPlugin(root, 'db'));
        expect(await reopened.items.countAsync()).toBe(0);
        expect(fs.existsSync(path.join(root, 'db'))).toBe(false);
        reopened[Symbol.dispose]();
    });
});
