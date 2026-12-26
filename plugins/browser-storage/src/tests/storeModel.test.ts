import { uuidv4 } from '@routier/core';
import type { IDbPlugin } from '@routier/core';
import { describeStoreModel } from '@routier/test-utils/storeModel/describeStoreModel';
import { BrowserStoragePlugin } from '../BrowserStoragePlugin';
import { MapStorage } from './mapStorage';

const storages = new WeakMap<IDbPlugin, MapStorage>();

const open = (databaseName: string, storage: MapStorage): IDbPlugin => {
    const plugin = new BrowserStoragePlugin(databaseName, storage);
    storages.set(plugin, storage);
    return plugin;
};

const storageOf = (plugin: IDbPlugin): MapStorage => {
    const storage = storages.get(plugin);

    if (storage == null) {
        throw new Error(`No storage was recorded for ${plugin.databaseName}`);
    }

    return storage;
};

describeStoreModel('browser-storage', () => open(`store-model-${uuidv4()}`, new MapStorage()), {
    reopen: plugin => open(plugin.databaseName, storageOf(plugin).copy()),
});
