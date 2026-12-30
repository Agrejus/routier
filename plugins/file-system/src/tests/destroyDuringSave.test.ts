import { afterEach, describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { s } from '@routier/core/schema';
import { Result, type ResultType } from '@routier/core/results';
import { FileSystemDbCollection } from '../FileSystemDbCollection';

const itemSchema = s.define('destroyDuringSave', { id: s.string().key(), name: s.string() }).compile();

const STORED = JSON.stringify([{ id: 'a', name: 'first' }]);

const roots: string[] = [];

afterEach(() => {
    for (const root of roots.splice(0)) {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

const newRoot = (contents: string | null) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'routier-destroy-during-save-'));
    roots.push(root);
    if (contents !== null) {
        fs.writeFileSync(path.join(root, `${itemSchema.collectionName}.json`), contents);
    }
    return root;
};

const fileOf = (root: string) => path.join(root, `${itemSchema.collectionName}.json`);

const load = (collection: FileSystemDbCollection) =>
    new Promise<ResultType<never>>(resolve => collection.load(resolve));

const save = (collection: FileSystemDbCollection) =>
    new Promise<ResultType<never>>(resolve => collection.save(resolve));

const destroy = (collection: FileSystemDbCollection) =>
    new Promise<ResultType<never>>(resolve => collection.destroy(resolve));

const loadedCollection = async (contents: string | null) => {
    const root = newRoot(contents);
    const collection = new FileSystemDbCollection(root, itemSchema);
    await load(collection);
    collection.add({ id: 'b', name: 'second' });
    return { root, collection };
};

describe('FileSystemDbCollection.destroy with a save in flight', () => {
    it('does not bring the file back (defect #111)', async () => {
        const { root, collection } = await loadedCollection(STORED);

        const saved = save(collection);
        await destroy(collection);
        await saved;

        expect(fs.existsSync(fileOf(root))).toBe(false);
    });

    it('ends empty after a fresh load', async () => {
        const { root, collection } = await loadedCollection(STORED);

        const saved = save(collection);
        await destroy(collection);
        await saved;
        const reopened = new FileSystemDbCollection(root, itemSchema);
        await load(reopened);

        expect(collection.size).toBe(0);
        expect(reopened.size).toBe(0);
    });

    it('answers the save first, then the destroy, both with success', async () => {
        const { collection } = await loadedCollection(STORED);
        const order: string[] = [];

        const saved = save(collection).then(result => order.push(`save:${result.ok}`));
        const destroyed = destroy(collection).then(result => order.push(`destroy:${result.ok}`));
        await Promise.all([saved, destroyed]);

        expect(order).toEqual([`save:${Result.SUCCESS}`, `destroy:${Result.SUCCESS}`]);
    });

    it('removes a file that the save in flight created', async () => {
        const { root, collection } = await loadedCollection(null);

        const saved = save(collection);
        const destroyed = await destroy(collection);
        await saved;

        expect(destroyed.ok).toBe(Result.SUCCESS);
        expect(fs.existsSync(fileOf(root))).toBe(false);
    });

    it('waits for every save in flight', async () => {
        const { root, collection } = await loadedCollection(STORED);
        const order: string[] = [];

        const first = save(collection).then(() => order.push('save'));
        const second = save(collection).then(() => order.push('save'));
        const destroyed = destroy(collection).then(() => order.push('destroy'));
        await Promise.all([first, second, destroyed]);

        expect(order).toEqual(['save', 'save', 'destroy']);
        expect(fs.existsSync(fileOf(root))).toBe(false);
    });

    it('still destroys when the save in flight fails', async () => {
        const parent = newRoot(null);
        const blocked = path.join(parent, 'not-a-directory');
        fs.writeFileSync(blocked, '');
        const collection = new FileSystemDbCollection(blocked, itemSchema);
        await load(collection);
        collection.add({ id: 'b', name: 'second' });

        const saved = save(collection);
        const destroyed = await destroy(collection);

        expect((await saved).ok).toBe(Result.ERROR);
        expect(destroyed.ok).toBe(Result.SUCCESS);
        expect(collection.size).toBe(0);
    });

    it('makes a load asked while the destroy waits end empty', async () => {
        const { collection } = await loadedCollection(STORED);

        const saved = save(collection);
        const destroyed = destroy(collection);
        const loaded = await load(collection);
        await Promise.all([saved, destroyed]);

        expect(loaded.ok).toBe(Result.SUCCESS);
        expect(collection.size).toBe(0);
    });
});

describe('FileSystemDbCollection.save with a destroy in flight', () => {
    it('runs after the destroy has answered', async () => {
        const { collection } = await loadedCollection(STORED);
        const order: string[] = [];

        const destroyed = destroy(collection).then(() => order.push('destroy'));
        const saved = save(collection).then(() => order.push('save'));
        await Promise.all([destroyed, saved]);

        expect(order).toEqual(['destroy', 'save']);
    });

    it('writes an empty collection, not the destroyed rows', async () => {
        const { root, collection } = await loadedCollection(STORED);

        const destroyed = destroy(collection);
        const saved = await save(collection);
        await destroyed;

        expect(saved.ok).toBe(Result.SUCCESS);
        expect(JSON.parse(fs.readFileSync(fileOf(root), 'utf8'))).toEqual([]);
    });

    it('writes a row added after the destroy finished', async () => {
        const { root, collection } = await loadedCollection(STORED);

        await destroy(collection);
        collection.add({ id: 'c', name: 'third' });
        await save(collection);

        expect(JSON.parse(fs.readFileSync(fileOf(root), 'utf8'))).toEqual([{ id: 'c', name: 'third' }]);
    });

    it('lets a later destroy remove what the save wrote', async () => {
        const { root, collection } = await loadedCollection(STORED);

        const destroyed = destroy(collection);
        const saved = save(collection);
        await Promise.all([destroyed, saved]);
        const again = await destroy(collection);

        expect(again.ok).toBe(Result.SUCCESS);
        expect(fs.existsSync(fileOf(root))).toBe(false);
    });
});
