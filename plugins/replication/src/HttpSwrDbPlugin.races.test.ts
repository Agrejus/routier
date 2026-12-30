import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { clientWins, serverWins, type ConflictResolver } from '@routier/core/plugins';
import type { BulkPersistResult } from '@routier/core/collections';
import type { DbPluginBulkPersistEvent } from '@routier/core/plugins';
import { PluginEventResult, Result, type PluginEventCallbackPartialResult } from '@routier/core/results';
import { uuid } from '@routier/core/utilities';
import { MemoryPlugin } from '@routier/memory-plugin';
import { HttpSwrDbPlugin, type HttpSwrDbPluginOptions } from './HttpSwrDbPlugin';
import { destroyEvent, installFetchMock, persistPlugin, queryPlugin, readQueueRows, sleep, waitFor, type HttpResponseSpec, type PersistChangeSet } from './__tests__/httpTestKit';

const SERVER_ROW = { id: 'x', name: 'Server' };

class HeldStore extends MemoryPlugin {
    hold: ((write: () => void) => void) | null = null;

    override bulkPersist(event: DbPluginBulkPersistEvent, done: PluginEventCallbackPartialResult<BulkPersistResult>): void {
        const hold = this.hold;

        if (hold == null) {
            super.bulkPersist(event, done);
            return;
        }

        hold(() => super.bulkPersist(event, done));
    }
}

const echoOf = (body: HttpResponseSpec['body']) =>
    typeof body === 'object' && body !== null && 'saved' in body && Array.isArray(body.saved) ? body.saved : null;

const opened: HttpSwrDbPlugin[] = [];

const destroyed = (plugin: HttpSwrDbPlugin) => new Promise<void>((resolve) => plugin.destroy(destroyEvent(), () => resolve()));

const open = (queueStore: MemoryPlugin, options: Partial<HttpSwrDbPluginOptions> = {}) => {
    const swrStore = new MemoryPlugin(`swr-${uuid(8)}`);
    const plugin = new HttpSwrDbPlugin(swrStore, {
        getUrl: (collection) => `https://api.test/${collection}`,
        unsyncedQueueStore: queueStore,
        autoSync: false,
        postOnPersist: false,
        maxAgeMs: 0,
        minRequestIntervalMs: 0,
        conditionalRevalidation: false,
        ...options,
    });
    opened.push(plugin);
    return { plugin, swrStore };
};

const seeded = async (queueStore: MemoryPlugin, options: Partial<HttpSwrDbPluginOptions> = {}) => {
    const http = installFetchMock();
    const swr = open(queueStore, options);
    await persistPlugin(swr.plugin, { adds: [SERVER_ROW] }, undefined, 0);
    await swr.plugin.syncNow();
    return { http, ...swr };
};

const gate = () => {
    let release: () => void = () => undefined;
    const opened = new Promise<void>((resolve) => {
        release = resolve;
    });
    return { opened, release };
};

const namesOf = async (store: MemoryPlugin) => JSON.stringify(await queryPlugin(store));

afterEach(async () => {
    jest.restoreAllMocks();
    await Promise.all(opened.splice(0).map(destroyed));
});

describe('HttpSwrDbPlugin races between a save and the network', () => {
    it.each<[string, PersistChangeSet, string]>([
        ['an edit', { updates: [{ id: 'x', name: 'Local' }] }, '[{"id":"x","name":"Local"}]'],
        ['a removal', { removes: [SERVER_ROW] }, '[]'],
        ['an addition', { adds: [{ id: 'y', name: 'Added' }] }, '[{"id":"x","name":"Server"},{"id":"y","name":"Added"}]'],
    ])('never lets a revalidate undo %s that is still being queued', async (_label, change, expected) => {
        const queueStore = new HeldStore(`queue-${uuid(8)}`);
        const queued = gate();
        const revalidated = gate();
        const { http, plugin, swrStore } = await seeded(queueStore, {
            onEvent: (event) => (event.type === 'read' ? revalidated.release() : undefined),
        });
        http.respondToGet(() => ({ status: 200, body: [SERVER_ROW] }));
        queueStore.hold = (write) => void queued.opened.then(write);
        const before = await namesOf(swrStore);

        const saved = persistPlugin(plugin, change, undefined, 0);
        await waitFor(async () => (await namesOf(swrStore)) !== before, 'the save to reach the local store');
        const read = queryPlugin(plugin);
        await Promise.race([revalidated.opened, sleep(200)]);
        queued.release();
        await Promise.all([saved, read, revalidated.opened]);

        expect(await namesOf(swrStore)).toBe(expected);
    });

    it.each<[string, 'local' | 'queue']>([
        ['the local store refuses it', 'local'],
        ['the queue cannot record it', 'queue'],
    ])('fails a save when %s', async (_label, refusing) => {
        const queueStore = new MemoryPlugin(`queue-${uuid(8)}`);
        const { plugin, swrStore } = await seeded(queueStore);
        jest.spyOn(refusing === 'local' ? swrStore : queueStore, 'bulkPersist').mockImplementation((event, done) => done(PluginEventResult.error(event.id, new Error('disk full'))));

        const { result } = await persistPlugin(plugin, { updates: [{ id: 'x', name: 'Local' }] }, undefined, 0);

        expect([result, await plugin.pendingCount()]).toEqual([expect.objectContaining({ ok: Result.ERROR }), 0]);
    });

    it('does not let the echo of a flush overwrite an edit made while it was in flight', async () => {
        const echoed = gate();
        const { http, plugin, swrStore } = await seeded(new MemoryPlugin(`queue-${uuid(8)}`), {
            translatePersistResponse: (_schema, body) => echoOf(body),
        });
        await persistPlugin(plugin, { updates: [{ id: 'x', name: 'Sent' }] }, undefined, 0);
        http.respondToPost(async () => {
            await echoed.opened;
            return { status: 200, body: { saved: [{ id: 'x', name: 'Sent' }] } };
        });
        const flushed = plugin.syncNow();
        await waitFor(() => http.posts.length === 2, 'the flush to reach the server');

        await persistPlugin(plugin, { updates: [{ id: 'x', name: 'Newer' }] }, undefined, 0);
        echoed.release();
        await flushed;

        expect([await namesOf(swrStore), await plugin.pendingCount()]).toEqual(['[{"id":"x","name":"Newer"}]', 1]);
    });

    it.each<[string, ConflictResolver]>([
        ['the server wins', serverWins()],
        ['the client wins', clientWins()],
    ])('keeps an edit made while a conflict was being settled when %s', async (_label, resolveConflict) => {
        const refused = gate();
        const queueStore = new MemoryPlugin(`queue-${uuid(8)}`);
        const { http, plugin, swrStore } = await seeded(queueStore, { resolveConflict });
        await persistPlugin(plugin, { updates: [{ id: 'x', name: 'Sent' }] }, undefined, 0);
        http.respondToPost(async () => {
            await refused.opened;
            return { status: 409, body: { id: 'x', name: 'Theirs' } };
        });
        const flushed = plugin.syncNow();
        await waitFor(() => http.posts.length === 2, 'the flush to reach the server');

        await persistPlugin(plugin, { updates: [{ id: 'x', name: 'Newer' }] }, undefined, 0);
        refused.release();
        await flushed;

        const queued = (await readQueueRows(queueStore)).map((row) => row.entityJson);
        expect([await namesOf(swrStore), queued]).toEqual(['[{"id":"x","name":"Newer"}]', ['{"id":"x","name":"Newer"}']]);
    });
});
