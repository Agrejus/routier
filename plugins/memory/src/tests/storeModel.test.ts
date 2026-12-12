import { uuidv4 } from '@routier/core';
import { describeStoreModel } from '@routier/test-utils/storeModel/describeStoreModel';
import { MemoryPlugin } from '../MemoryPlugin';

describeStoreModel('memory', () => new MemoryPlugin(`store-model-${uuidv4()}`), {
    reopen: plugin => new MemoryPlugin(plugin.databaseName),
});
