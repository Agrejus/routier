import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from '@jest/globals';
import { uuidv4 } from '@routier/core';
import { describeStoreModel } from '@routier/test-utils/storeModel/describeStoreModel';
import { SqliteDbPlugin } from '../index';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'routier-sqlite-store-model-'));

afterAll(() => {
    fs.rmSync(directory, { recursive: true, force: true });
});

describeStoreModel('sqlite', () => new SqliteDbPlugin(path.join(directory, `${uuidv4()}.sqlite`)), {
    reopen: plugin => new SqliteDbPlugin(plugin.databaseName),
});
