import { afterEach, describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileSystemPlugin } from '../FileSystemPlugin';

const roots: string[] = [];

const newRoot = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'routier-directory-'));
    roots.push(root);
    return root;
};

afterEach(() => {
    for (const root of roots.splice(0)) {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

describe('FileSystemPlugin directory', () => {
    it('creates a missing directory and its missing parents', () => {
        const directory = path.join(newRoot(), 'parent', 'child');

        new FileSystemPlugin(directory, 'db');

        expect(fs.statSync(directory).isDirectory()).toBe(true);
    });

    it('leaves a path that already exists untouched', () => {
        const existing = path.join(newRoot(), 'existing');
        fs.writeFileSync(existing, 'kept');

        new FileSystemPlugin(existing, 'db');

        expect(fs.readFileSync(existing, 'utf8')).toBe('kept');
    });
});
