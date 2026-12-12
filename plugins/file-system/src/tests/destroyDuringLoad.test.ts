import { afterEach, describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { s } from '@routier/core/schema';
import { FileSystemDbCollection } from '../FileSystemDbCollection';

const itemSchema = s.define('destroyDuringLoad', { id: s.string().key(), name: s.string() }).compile();

const roots: string[] = [];

afterEach(() => {
    for (const root of roots.splice(0)) {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

const loadThenDestroy = async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'routier-destroy-during-load-'));
    roots.push(root);
    fs.writeFileSync(path.join(root, `${itemSchema.collectionName}.json`), JSON.stringify([{ id: 'a', name: 'first' }]));
    const collection = new FileSystemDbCollection(root, itemSchema);

    const loaded = new Promise<void>(resolve => collection.load(() => resolve()));
    await new Promise<void>(resolve => collection.destroy(() => resolve()));
    await loaded;

    return collection;
};

describe('FileSystemDbCollection.destroy with a load in flight', () => {
    it.failing('does not bring the destroyed rows back (known defect #73)', async () => {
        const collection = await loadThenDestroy();

        expect(collection.size).toBe(0);
    });
});
