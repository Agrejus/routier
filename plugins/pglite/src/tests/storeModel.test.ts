import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from '@jest/globals';
import { uuidv4 } from '@routier/core';
import { describeStoreModel } from '@routier/test-utils/storeModel/describeStoreModel';
import { configuredRuns } from '@routier/test-utils/arbitraries/changeOps';
import { PGliteDbPlugin } from '../index';
import { whenPGliteCanRun } from './vmModules';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'routier-pglite-store-model-'));

afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
});

whenPGliteCanRun('store model: pglite', () => describeStoreModel(
    'pglite',
    () => new PGliteDbPlugin(path.join(root, uuidv4())),
    { numRuns: Math.ceil(configuredRuns() / 10) },
));
