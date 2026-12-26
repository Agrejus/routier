import { afterEach, describe, expect, it, jest } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { uuidv4 } from '@routier/core';
import { SchemaCollection } from '@routier/core/collections';
import { DbPluginEvent } from '@routier/core/plugins';
import { PluginEventResultType } from '@routier/core/results';
import { FileSystemPlugin } from '../FileSystemPlugin';

const destroyEvent = (): DbPluginEvent => ({ id: uuidv4(), schemas: new SchemaCollection(), source: 'test', action: 'destroy' });

const destroy = (plugin: FileSystemPlugin) =>
    new Promise<PluginEventResultType<never>>(resolve => plugin.destroy(destroyEvent(), resolve));

const tempRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'routier-destroy-'));

const refusal = (target: string, parent: string) => new Error(
    `Refusing to destroy database: "${target}" is not a direct child of "${parent}". ` +
    `A recursive delete outside the configured directory would remove unrelated databases.`
);

const lockedDirectories: string[] = [];

afterEach(() => {
    jest.restoreAllMocks();
    for (const directory of lockedDirectories.splice(0)) {
        fs.chmodSync(directory, 0o700);
    }
});

describe('FileSystemPlugin.destroy blast radius', () => {
    it('removes only its own database directory', async () => {
        const root = tempRoot();
        const mine = `db-${uuidv4()}`;
        const sibling = `db-${uuidv4()}`;

        fs.mkdirSync(path.join(root, mine), { recursive: true });
        fs.writeFileSync(path.join(root, mine, 'products.json'), '[]');
        fs.mkdirSync(path.join(root, sibling), { recursive: true });
        fs.writeFileSync(path.join(root, sibling, 'products.json'), '[]');

        const result = await destroy(new FileSystemPlugin(root, mine));

        expect(result.ok).toBe('success');
        expect(fs.existsSync(path.join(root, mine))).toBe(false);
        expect(fs.existsSync(path.join(root, sibling, 'products.json'))).toBe(true);
        expect(fs.existsSync(root)).toBe(true);
    });

    it('succeeds when the database was never written', async () => {
        const root = tempRoot();

        const result = await destroy(new FileSystemPlugin(root, `db-${uuidv4()}`));

        expect(result.ok).toBe('success');
        expect(fs.existsSync(root)).toBe(true);
    });

    it('refuses to destroy when the database name is empty', async () => {
        const root = tempRoot();
        fs.writeFileSync(path.join(root, 'bystander.json'), '[]');

        const result = await destroy(new FileSystemPlugin(root, ''));

        expect(result.ok).toBe('error');
        expect(fs.existsSync(path.join(root, 'bystander.json'))).toBe(true);
    });

    it('explains why it refused to destroy', async () => {
        const root = tempRoot();

        const result = await destroy(new FileSystemPlugin(root, ''));

        expect(result).toEqual(expect.objectContaining({ ok: 'error', error: refusal(root, root) }));
    });

    it('refuses to destroy the filesystem root', async () => {
        jest.spyOn(fs, 'rm').mockImplementation(() => {
            throw new Error('fs.rm reached');
        });

        const root = path.parse(os.tmpdir()).root;

        const result = await destroy(new FileSystemPlugin(root, ''));

        expect(result).toEqual(expect.objectContaining({ ok: 'error', error: refusal(root, root) }));
    });

    it('refuses to destroy when the database name is a dot', async () => {
        const root = tempRoot();
        fs.writeFileSync(path.join(root, 'bystander.json'), '[]');

        const result = await destroy(new FileSystemPlugin(root, '.'));

        expect(result.ok).toBe('error');
        expect(fs.existsSync(path.join(root, 'bystander.json'))).toBe(true);
    });

    it('refuses to destroy a path that escapes the configured directory', async () => {
        const root = tempRoot();
        const outside = path.join(root, 'outside.json');
        fs.writeFileSync(outside, '[]');
        const nested = path.join(root, 'nested');
        fs.mkdirSync(nested, { recursive: true });

        const result = await destroy(new FileSystemPlugin(nested, '..'));

        expect(result.ok).toBe('error');
        expect(fs.existsSync(outside)).toBe(true);
    });

    it('refuses a nested database name rather than reaching into a subdirectory', async () => {
        const root = tempRoot();
        fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
        fs.writeFileSync(path.join(root, 'a', 'keep.json'), '[]');

        const result = await destroy(new FileSystemPlugin(root, path.join('a', 'b')));

        expect(result.ok).toBe('error');
        expect(fs.existsSync(path.join(root, 'a', 'keep.json'))).toBe(true);
    });
});

describe('FileSystemPlugin.destroy failures', () => {
    it('reports an error when the files cannot be removed', async () => {
        const root = tempRoot();
        const database = path.join(root, 'db');
        fs.mkdirSync(database);
        fs.writeFileSync(path.join(database, 'products.json'), '[]');
        fs.chmodSync(database, 0o500);
        lockedDirectories.push(database);

        const result = await destroy(new FileSystemPlugin(root, 'db'));

        expect(result.ok).toBe('error');
    });

    it('reports an error when the database path is not a valid path', async () => {
        const root = tempRoot();

        const result = await destroy(new FileSystemPlugin(root, 'bad\0name'));

        expect(result.ok).toBe('error');
    });
});
