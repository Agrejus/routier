import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { BulkPersistResult } from '@routier/core/collections';
import type { DbPluginBulkPersistEvent } from '@routier/core/plugins';
import { PluginEventResult, Result } from '@routier/core/results';
import type { PluginEventCallbackPartialResult } from '@routier/core/results';
import { logger, uuid } from '@routier/core/utilities';
import { MemoryPlugin } from '@routier/memory-plugin';
import { HttpSwrDbPlugin } from './HttpSwrDbPlugin';
import { createPersistEvent, destroyEvent, installFetchMock, queryPlugin, testSchema, waitFor, writeQueueRows } from './__tests__/httpTestKit';

const showFailure = new Error('store is read-only');

class RefusingStore extends MemoryPlugin {
    refuseRevalidate = false;

    override bulkPersist(event: DbPluginBulkPersistEvent, done: PluginEventCallbackPartialResult<BulkPersistResult>): void {
        if (this.refuseRevalidate && event.reason === 'revalidate') {
            done(PluginEventResult.error(event.id, showFailure));
            return;
        }

        super.bulkPersist(event, done);
    }
}

const deadRow = (id: string, collectionName: string, recordId: string) => ({
    id,
    collectionName,
    recordIds: `["${recordId}"]`,
    changeKind: 'add',
    entityJson: JSON.stringify({ id: recordId, name: 'Queued' }),
    seq: 1,
    status: 'dead',
});

describe('HttpSwrDbPlugin retrying dead letters', () => {
    let swrStore: RefusingStore;
    let queueStore: MemoryPlugin;
    let plugin: HttpSwrDbPlugin;

    beforeEach(() => {
        installFetchMock();
        swrStore = new RefusingStore(`swr-${uuid(8)}`);
        queueStore = new MemoryPlugin(`queue-${uuid(8)}`);
        plugin = new HttpSwrDbPlugin(swrStore, {
            getUrl: collection => `https://api.test/${collection}`,
            unsyncedQueueStore: queueStore,
            autoSync: false,
            postOnPersist: false,
        });
    });

    afterEach(async () => {
        jest.restoreAllMocks();
        await new Promise<void>(resolve => plugin.destroy(destroyEvent(), () => resolve()));
    });

    const storedRows = async () => (await queryPlugin(swrStore)).map(row => JSON.stringify(row)).sort();

    it('does not announce a retry when nothing is dead', async () => {
        const info = jest.spyOn(logger, 'info').mockImplementation(() => undefined);

        await plugin.retryDeadLetters();

        expect(info).not.toHaveBeenCalledWith('[HttpSwrDbPlugin] retrying dead-lettered changes', expect.anything());
    });

    it('announces how many changes it revived', async () => {
        const info = jest.spyOn(logger, 'info').mockImplementation(() => undefined);
        await writeQueueRows(queueStore, [deadRow('dead', 'swrHardening', 'x')]);

        await plugin.retryDeadLetters();

        expect(info).toHaveBeenCalledWith('[HttpSwrDbPlugin] retrying dead-lettered changes', { revived: 1 });
    });

    it('does not warn about a revived change for a collection it has not seen', async () => {
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        await writeQueueRows(queueStore, [deadRow('dead', 'swrHardening', 'x')]);

        await plugin.retryDeadLetters();

        expect(warn).not.toHaveBeenCalled();
    });

    it('warns when the local store refuses to show a revived change', async () => {
        await queryPlugin(plugin);
        await writeQueueRows(queueStore, [deadRow('dead', 'swrHardening', 'x')]);
        swrStore.refuseRevalidate = true;
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        await plugin.retryDeadLetters();

        expect(warn).toHaveBeenCalledWith('[HttpSwrDbPlugin] could not show the revived changes locally', { error: showFailure });
    });

    it('shows only the revived changes of each collection', async () => {
        await queryPlugin(plugin);
        await writeQueueRows(queueStore, [
            deadRow('dead-x', 'swrHardening', 'x'),
            { ...deadRow('pending-y', 'swrHardening', 'y'), status: 'pending' },
            { ...deadRow('pending-z', 'swrHardening', 'z'), status: 'pending' },
            deadRow('dead-y', 'otherCollection', 'y'),
        ]);

        await plugin.retryDeadLetters();

        expect(await storedRows()).toEqual([JSON.stringify({ id: 'x', name: 'Queued' })]);
    });
});

describe('HttpSwrDbPlugin acknowledging a save', () => {
    let plugin: HttpSwrDbPlugin;

    beforeEach(() => {
        installFetchMock();
        plugin = new HttpSwrDbPlugin(new MemoryPlugin(`swr-${uuid(8)}`), {
            getUrl: collection => `https://api.test/${collection}`,
            unsyncedQueueStore: new MemoryPlugin(`queue-${uuid(8)}`),
            autoSync: false,
            postOnPersist: false,
        });
    });

    afterEach(async () => {
        await new Promise<void>(resolve => plugin.destroy(destroyEvent(), () => resolve()));
    });

    it('answers with the rows it saved', async () => {
        const event = createPersistEvent({ adds: [{ id: 'a', name: 'Saved' }] });

        const adds = await new Promise<unknown[]>(resolve => plugin.bulkPersist(event, result => {
            resolve(result.ok === Result.SUCCESS ? result.data.get(testSchema.id).adds : []);
        }));

        expect(adds).toEqual([{ id: 'a', name: 'Saved' }]);
    });

    it('tells subscribers about the rows it saved', async () => {
        const heard: unknown[] = [];
        const subscription = testSchema.createSubscription(undefined, plugin.databaseName);
        subscription.onMessage(changes => heard.push(...changes.adds));

        await new Promise<void>(resolve => plugin.bulkPersist(createPersistEvent({ adds: [{ id: 'a', name: 'Saved' }] }), () => resolve()));
        await waitFor(() => heard.length > 0, 'the subscription to hear the save');
        subscription[Symbol.dispose]();

        expect(heard).toEqual([{ id: 'a', name: 'Saved' }]);
    });
});
