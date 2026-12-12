import { uuidv4 } from '@routier/core';
import { describeStoreModel } from '@routier/test-utils/storeModel/describeStoreModel';
import { DexiePlugin } from '../DexiePlugin';

describeStoreModel('dexie', () => new DexiePlugin(`store-model-${uuidv4()}`), {
    reopen: plugin => new DexiePlugin(plugin.databaseName),
});
