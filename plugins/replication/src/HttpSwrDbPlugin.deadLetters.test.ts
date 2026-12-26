import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { MemoryPlugin } from '@routier/memory-plugin';
import { PluginEventResult } from '@routier/core/results';
import { uuid } from '@routier/core/utilities';
import { HttpSwrDbPlugin } from './HttpSwrDbPlugin';
import { createRetry } from './retry';
import { destroyEvent, installFetchMock, persistPlugin, queryPlugin, waitFor, writeQueueRows, type FetchCall } from './__tests__/httpTestKit';

const removesIn = (call: FetchCall) => JSON.stringify(call.body).includes('"removes":[{');

describe('HttpSwrDbPlugin dead letters', () => {
    let http: ReturnType<typeof installFetchMock>;
    let swrStore: MemoryPlugin;
    let plugin: HttpSwrDbPlugin;

    beforeEach(() => {
        http = installFetchMock();
        swrStore = new MemoryPlugin(`swr-${uuid(8)}`);
        plugin = new HttpSwrDbPlugin(swrStore, {
            getUrl: (collection) => `https://api.test/${collection}`,
            unsyncedQueueStore: new MemoryPlugin(`queue-${uuid(8)}`),
            autoSync: false,
            postOnPersist: false,
            maxAgeMs: 0,
            onError: createRetry({ maxAttempts: 1 }),
        });
    });

    afterEach((done) => {
        jest.restoreAllMocks();
        plugin.destroy(destroyEvent(), () => done());
    });

    it('retires a dead-lettered change once a newer change to the same row is confirmed', async () => {
        await persistPlugin(plugin, { adds: [{ id: 'x', name: 'First' }] });
        await plugin.syncNow();
        http.respondToPost((call) => (removesIn(call) ? { status: 422 } : { status: 200, body: {} }));
        await persistPlugin(plugin, { removes: [{ id: 'x', name: 'First' }] });
        await plugin.syncNow();
        await persistPlugin(plugin, { adds: [{ id: 'x', name: 'Again' }] });
        await plugin.syncNow();
        http.respondToPost(() => ({ status: 200, body: {} }));
        const postsBefore = http.posts.length;

        const retried = await plugin.retryDeadLetters();

        expect([retried.revived, http.posts.length - postsBefore, await plugin.deadLetters()]).toEqual([0, 0, []]);
    });

    it('tells the server that the confirmed change retires the dead-lettered one (defect #119)', async () => {
        await persistPlugin(plugin, { adds: [{ id: 'x', name: 'First' }] });
        await plugin.syncNow();
        http.respondToPost((call) => (removesIn(call) ? { status: 422 } : { status: 200, body: {} }));
        await persistPlugin(plugin, { removes: [{ id: 'x', name: 'First' }] });
        await plugin.syncNow();
        const [dead] = await plugin.deadLetters();
        const postsBefore = http.posts.length;

        await persistPlugin(plugin, { adds: [{ id: 'x', name: 'Again' }] });
        await plugin.syncNow();

        const sent = http.posts.slice(postsBefore).map((call) => JSON.stringify(call.body));
        expect(sent).toEqual([expect.stringContaining(`"supersededOpIds":["${dead?.opId ?? 'missing'}"]`)]);
    });

    it('lists no superseded opIds when no dead letter is retired', async () => {
        await persistPlugin(plugin, { adds: [{ id: 'x', name: 'First' }] });
        await plugin.syncNow();
        const postsBefore = http.posts.length;

        await persistPlugin(plugin, { adds: [{ id: 'y', name: 'Other' }] });
        await plugin.syncNow();

        const sent = http.posts.slice(postsBefore).map((call) => JSON.stringify(call.body));
        expect(sent.map((body) => body.includes('supersededOpIds'))).toEqual([false]);
    });

    it('shows a revived change in the local store while it waits to be sent', async () => {
        await persistPlugin(plugin, { adds: [{ id: 'x', name: 'Server' }] });
        await plugin.syncNow();
        http.respondToPost(() => ({ status: 422 }));
        await persistPlugin(plugin, { updates: [{ id: 'x', name: 'Local' }] });
        await plugin.syncNow();
        http.respondToGet(() => ({ status: 200, body: [{ id: 'x', name: 'Server' }] }));
        await queryPlugin(plugin);
        await waitFor(async () => JSON.stringify(await queryPlugin(swrStore)).includes('Server'), 'the revalidate to restore the server row');
        http.respondToPost(() => ({ status: 503 }));

        await plugin.retryDeadLetters();

        expect(await queryPlugin(swrStore)).toEqual([expect.objectContaining({ id: 'x', name: 'Local' })]);
    });

    it('still retries a dead letter for a collection it has not seen since it started', async () => {
        const queueStore = new MemoryPlugin(`queue-${uuid(8)}`);
        await writeQueueRows(queueStore, [{ id: 'row', collectionName: 'swrHardening', recordIds: '["x"]', changeKind: 'add', entityJson: '{"id":"x","name":"Stored"}', seq: 1, status: 'dead' }]);
        const restarted = new HttpSwrDbPlugin(swrStore, {
            getUrl: (collection) => `https://api.test/${collection}`,
            unsyncedQueueStore: queueStore,
            autoSync: false,
        });

        const retried = await restarted.retryDeadLetters();
        await new Promise<void>((resolve) => restarted.destroy(destroyEvent(), () => resolve()));

        expect([retried, await queryPlugin(swrStore)]).toEqual([{ revived: 1, outcome: { sent: 1, failed: 0, rejected: 0, resolved: 0 } }, []]);
    });

    it('still retries a dead letter when the local store refuses to show it', async () => {
        await persistPlugin(plugin, { adds: [{ id: 'x', name: 'Server' }] });
        await plugin.syncNow();
        http.respondToPost(() => ({ status: 422 }));
        await persistPlugin(plugin, { updates: [{ id: 'x', name: 'Local' }] });
        await plugin.syncNow();
        jest.spyOn(swrStore, 'bulkPersist').mockImplementation((event, done) => done(PluginEventResult.error(event.id, new Error('store is read-only'))));
        http.respondToPost(() => ({ status: 200, body: {} }));

        const retried = await plugin.retryDeadLetters();

        expect(retried).toEqual({ revived: 1, outcome: { sent: 1, failed: 0, rejected: 0, resolved: 0 } });
    });

    it('shows a revived remove as gone from the local store', async () => {
        await persistPlugin(plugin, { adds: [{ id: 'x', name: 'Server' }] });
        await plugin.syncNow();
        http.respondToPost(() => ({ status: 422 }));
        await persistPlugin(plugin, { removes: [{ id: 'x', name: 'Server' }] });
        await plugin.syncNow();
        http.respondToGet(() => ({ status: 200, body: [{ id: 'x', name: 'Server' }] }));
        await queryPlugin(plugin);
        await waitFor(async () => (await queryPlugin(swrStore)).length === 1, 'the revalidate to restore the server row');
        http.respondToPost(() => ({ status: 503 }));

        await plugin.retryDeadLetters();

        expect(await queryPlugin(swrStore)).toEqual([]);
    });
});
