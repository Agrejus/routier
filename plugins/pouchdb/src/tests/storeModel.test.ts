import { uuidv4 } from '@routier/core';
import { describeStoreModel } from '@routier/test-utils/storeModel/describeStoreModel';
import { PouchDbPlugin } from '../PouchDbPlugin';

describeStoreModel('pouchdb', () => new PouchDbPlugin(`store-model-${uuidv4()}`), {
    reopen: plugin => new PouchDbPlugin(plugin.databaseName),
});
