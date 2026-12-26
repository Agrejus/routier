import { afterEach, describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { s } from '@routier/core/schema';
import { Result, type ResultType } from '@routier/core/results';
import { FileSystemDbCollection } from '../FileSystemDbCollection';

const itemSchema = s.define('destroyDuringLoad', { id: s.string().key(), name: s.string() }).compile();

const STORED = JSON.stringify([{ id: 'a', name: 'first' }]);

const roots: string[] = [];
const lockedDirectories: string[] = [];

afterEach(() => {
    for (const directory of lockedDirectories.splice(0)) {
        fs.chmodSync(directory, 0o700);
    }
    for (const root of roots.splice(0)) {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

const newRoot = (contents: string | null) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'routier-destroy-during-load-'));
    roots.push(root);
    if (contents !== null) {
        fs.writeFileSync(path.join(root, `${itemSchema.collectionName}.json`), contents);
    }
    return root;
};

const fileOf = (root: string) => path.join(root, `${itemSchema.collectionName}.json`);

const load = (collection: FileSystemDbCollection) =>
    new Promise<ResultType<never>>(resolve => collection.load(resolve));

const destroy = (collection: FileSystemDbCollection) =>
    new Promise<ResultType<never>>(resolve => collection.destroy(resolve));

const loadThenDestroy = async () => {
    const collection = new FileSystemDbCollection(newRoot(STORED), itemSchema);

    const loaded = load(collection);
    await destroy(collection);
    await loaded;

    return collection;
};

describe('FileSystemDbCollection.destroy with a load in flight', () => {
    it('does not bring the destroyed rows back (defect #74)', async () => {
        const collection = await loadThenDestroy();

        expect(collection.size).toBe(0);
    });

    it('answers the load that was in flight with success', async () => {
        const collection = new FileSystemDbCollection(newRoot(STORED), itemSchema);

        const loaded = load(collection);
        const destroyed = destroy(collection);

        expect((await loaded).ok).toBe(Result.SUCCESS);
        expect((await destroyed).ok).toBe(Result.SUCCESS);
    });

    it('removes the file once the read settles', async () => {
        const root = newRoot(STORED);
        const collection = new FileSystemDbCollection(root, itemSchema);

        const loaded = load(collection);
        await destroy(collection);
        await loaded;

        expect(fs.existsSync(fileOf(root))).toBe(false);
    });

    it('destroys after a read that failed', async () => {
        const root = newRoot('{ not json');
        const collection = new FileSystemDbCollection(root, itemSchema);

        const loaded = load(collection);
        const destroyed = await destroy(collection);

        expect((await loaded).ok).toBe(Result.ERROR);
        expect(destroyed.ok).toBe(Result.SUCCESS);
        expect(fs.existsSync(fileOf(root))).toBe(false);
    });

    it('answers every destroy asked while a read is in flight', async () => {
        const root = newRoot(STORED);
        const collection = new FileSystemDbCollection(root, itemSchema);

        const loaded = load(collection);
        const results = await Promise.all([destroy(collection), destroy(collection)]);
        await loaded;

        expect(results.map(result => result.ok)).toEqual([Result.SUCCESS, Result.SUCCESS]);
        expect(collection.size).toBe(0);
        expect(fs.existsSync(fileOf(root))).toBe(false);
    });
});

describe('FileSystemDbCollection.load with a destroy in flight', () => {
    it('waits for the destroy and ends empty', async () => {
        const root = newRoot(STORED);
        const collection = new FileSystemDbCollection(root, itemSchema);

        const destroyed = destroy(collection);
        const loaded = await load(collection);
        await destroyed;

        expect(loaded.ok).toBe(Result.SUCCESS);
        expect(collection.size).toBe(0);
        expect(fs.existsSync(fileOf(root))).toBe(false);
    });

    it('answers only after the destroy has answered', async () => {
        const collection = new FileSystemDbCollection(newRoot(STORED), itemSchema);
        const order: string[] = [];

        const destroyed = destroy(collection).then(() => order.push('destroy'));
        const loaded = load(collection).then(() => order.push('load'));
        await Promise.all([destroyed, loaded]);

        expect(order).toEqual(['destroy', 'load']);
    });

    it('reads a file written after the destroy finished', async () => {
        const root = newRoot(STORED);
        const collection = new FileSystemDbCollection(root, itemSchema);

        await destroy(collection);
        fs.writeFileSync(fileOf(root), JSON.stringify([{ id: 'b', name: 'second' }]));
        await load(collection);

        expect(collection.size).toBe(1);
    });

    it('runs a second destroy after the first', async () => {
        const root = newRoot(STORED);
        const collection = new FileSystemDbCollection(root, itemSchema);

        const results = await Promise.all([destroy(collection), destroy(collection)]);

        expect(results.map(result => result.ok)).toEqual([Result.SUCCESS, Result.SUCCESS]);
        expect(fs.existsSync(fileOf(root))).toBe(false);
    });

    it('destroys an unloaded collection with no file', async () => {
        const root = newRoot(null);
        const collection = new FileSystemDbCollection(root, itemSchema);

        const destroyed = await destroy(collection);
        const loaded = await load(collection);

        expect(destroyed.ok).toBe(Result.SUCCESS);
        expect(loaded.ok).toBe(Result.SUCCESS);
        expect(collection.size).toBe(0);
    });
});

describe('FileSystemDbCollection.destroy when the unlink fails', () => {
    const lockedCollection = async () => {
        const root = newRoot(STORED);
        const collection = new FileSystemDbCollection(root, itemSchema);
        await load(collection);
        fs.chmodSync(root, 0o500);
        lockedDirectories.push(root);
        return { root, collection };
    };

    it('reports the error and keeps the rows', async () => {
        const { collection } = await lockedCollection();

        const destroyed = await destroy(collection);

        expect(destroyed.ok).toBe(Result.ERROR);
        expect(collection.size).toBe(1);
    });

    it('answers a load asked during the failed destroy from the kept rows', async () => {
        const { collection } = await lockedCollection();

        const destroyed = destroy(collection);
        const loaded = await load(collection);
        await destroyed;

        expect(loaded.ok).toBe(Result.SUCCESS);
        expect(collection.size).toBe(1);
    });

    it('destroys on a later attempt once the unlink can succeed', async () => {
        const { root, collection } = await lockedCollection();

        await destroy(collection);
        fs.chmodSync(root, 0o700);
        const destroyed = await destroy(collection);

        expect(destroyed.ok).toBe(Result.SUCCESS);
        expect(collection.size).toBe(0);
        expect(fs.existsSync(fileOf(root))).toBe(false);
    });
});
