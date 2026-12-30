import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from '@jest/globals';
import { uuidv4 } from '@routier/core';
import { describeStoreModel } from '@routier/test-utils/storeModel/describeStoreModel';
import { FileSystemPlugin } from '../FileSystemPlugin';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'routier-file-system-store-model-'));

afterAll(() => {
    fs.rmSync(directory, { recursive: true, force: true });
});

describeStoreModel('file-system', () => new FileSystemPlugin(directory, `store-model-${uuidv4()}`), {
    reopen: plugin => {
        const name = `store-model-${uuidv4()}`;
        if (fs.existsSync(plugin.databaseName)) {
            fs.cpSync(plugin.databaseName, path.join(directory, name), { recursive: true });
        }

        return new FileSystemPlugin(directory, name);
    },
});
