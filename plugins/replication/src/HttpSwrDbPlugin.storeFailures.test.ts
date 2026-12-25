import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { BulkPersistResult } from '@routier/core/collections';
import type { DbPluginBulkPersistEvent, DbPluginQueryEvent, ITranslatedValue } from '@routier/core/plugins';
import { PluginEventResult, Result } from '@routier/core/results';
import type { PluginEventCallbackPartialResult, PluginEventCallbackResult } from '@routier/core/results';
import { logger, uuid } from '@routier/core/utilities';
import { MemoryPlugin } from '@routier/memory-plugin';
import { HttpSwrDbPlugin } from './HttpSwrDbPlugin';
import { s } from '@routier/core/schema';
import { createPersistEvent, createQueryEvent, destroyEvent, installFetchMock, queryPlugin, waitFor, writeQueueRows } from './__tests__/httpTestKit';

const otherSchema = s.define('swrOther', { id: s.string().key().identity(), name: s.string() }).compile();

type QueryFault = { kind: 'error'; error: Error } | { kind: 'throw'; thrown: string | Error } | null;

class FaultyStore extends MemoryPlugin {
    queryFault: QueryFault = null;
    echoQueryFails = false;
    echoPersistFails = false;

    override query<TRoot extends {}, TShape = TRoot>(event: DbPluginQueryEvent<TRoot, TShape>, done: PluginEventCallbackResult<ITranslatedValue<TShape>>): void {
        if (this.queryFault?.kind === 'throw') {
            throw this.queryFault.thrown;
        }

        if (this.queryFault?.kind === 'error' || (this.echoQueryFails && event.reason === 'persist-echo')) {
            done(PluginEventResult.error(event.id, new Error('store query failed')));
            return;
        }

        super.query(event, done);
    }

    override bulkPersist(event: DbPluginBulkPersistEvent, done: PluginEventCallbackPartialResult<BulkPersistResult>): void {
        if (this.echoPersistFails && event.reason === 'persist-echo') {
            done(PluginEventResult.error(event.id, new Error('echo write failed')));
            return;
        }

        super.bulkPersist(event, done);
    }
}

describe('HttpSwrDbPlugin when its store fails', () => {
    let http: ReturnType<typeof installFetchMock>;
    let swrStore: FaultyStore;
    let queueStore: MemoryPlugin;
    let translate: jest.Mock<(schema: unknown, body: unknown) => unknown[] | null>;
    let plugin: HttpSwrDbPlugin;

    beforeEach(() => {
        http = installFetchMock();
        swrStore = new FaultyStore(`swr-${uuid(8)}`);
        queueStore = new MemoryPlugin(`queue-${uuid(8)}`);
        translate = jest.fn<(schema: unknown, body: unknown) => unknown[] | null>(() => [{ id: 'a', name: 'server' }]);
        plugin = new HttpSwrDbPlugin(swrStore, {
            getUrl: collection => `https://api.test/${collection}`,
            unsyncedQueueStore: queueStore,
            autoSync: false,
            writeBatchDelayMs: 0,
            translatePersistResponse: (schema, body) => translate(schema, body),
        });
    });

    afterEach(async () => {
        jest.restoreAllMocks();
        await new Promise<void>(resolve => plugin.destroy(destroyEvent(), () => resolve()));
    });

    const queryError = () => new Promise<Error | null>(resolve => {
        plugin.query(createQueryEvent(), result => resolve(result.ok === Result.ERROR ? result.error : null));
    });

    const saveAndSync = async () => {
        await new Promise<void>(resolve => plugin.bulkPersist(createPersistEvent({ adds: [{ id: 'a', name: 'local' }] }), () => resolve()));
        await plugin.syncNow();
    };

    it('answers a read with the store error', async () => {
        const failure = new Error('store query failed');
        swrStore.queryFault = { kind: 'error', error: failure };
        jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        expect(await queryError()).toEqual(failure);
    });

    it('warns when the store cannot answer a read', async () => {
        swrStore.queryFault = { kind: 'error', error: new Error('store query failed') };
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        await queryError();

        expect(warn).toHaveBeenCalledWith('[HttpSwrDbPlugin] swrStore query failed', { collectionName: 'swrHardening', error: expect.any(Error) });
    });

    it('does not fetch when the store cannot answer a read', async () => {
        swrStore.queryFault = { kind: 'error', error: new Error('store query failed') };
        jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        await queryError();

        expect(http.gets).toHaveLength(0);
    });

    it('answers a read with the error a throwing store raised', async () => {
        const thrown = new Error('store blew up');
        swrStore.queryFault = { kind: 'throw', thrown };

        expect(await queryError()).toBe(thrown);
    });

    it('wraps a non-error a throwing store raised', async () => {
        swrStore.queryFault = { kind: 'throw', thrown: 'store blew up' };

        expect((await queryError())?.message).toBe('store blew up');
    });

    it('logs a save whose ack throws instead of rejecting', async () => {
        const failure = new Error('ack handler failed');
        const logged = new Promise<unknown[]>(resolve => {
            jest.spyOn(logger, 'error').mockImplementation((...args: unknown[]) => resolve(args));
        });
        const event = createPersistEvent({ adds: [{ id: 'a', name: 'local' }] });

        plugin.bulkPersist(event, () => {
            throw failure;
        });

        expect(await logged).toEqual(['[HttpSwrDbPlugin] bulkPersistAsync rejected unexpectedly', { eventId: event.id, error: failure }]);
    });

    it('warns when translatePersistResponse throws', async () => {
        const failure = new Error('bad echo');
        translate.mockImplementation(() => {
            throw failure;
        });
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        await saveAndSync();

        expect(warn).toHaveBeenCalledWith('[HttpSwrDbPlugin] translatePersistResponse threw', { collectionName: 'swrHardening', error: failure });
    });

    it('does not translate the echo of a collection it has no schema for', async () => {
        await writeQueueRows(queueStore, [{ id: 'q1', collectionName: 'swrHardening', recordIds: '["a"]', changeKind: 'add', entityJson: '{"id":"a","name":"local"}' }]);

        await plugin.syncNow();

        expect(translate).not.toHaveBeenCalled();
    });

    it.each([
        ['reading the store', (store: FaultyStore) => { store.echoQueryFails = true; }],
        ['writing the echo', (store: FaultyStore) => { store.echoPersistFails = true; }],
    ])('still confirms the change when %s fails during reconcile', async (_, fail) => {
        fail(swrStore);
        jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        await saveAndSync();

        await waitFor(async () => (await plugin.pendingCount()) === 0, 'the change to be confirmed');
        expect(http.posts).toHaveLength(1);
    });

    it.each([
        ['reading the store', 'store query failed', (store: FaultyStore) => { store.echoQueryFails = true; }],
        ['writing the echo', 'echo write failed', (store: FaultyStore) => { store.echoPersistFails = true; }],
    ])('warns with the store error when %s fails during reconcile', async (_, message, fail) => {
        fail(swrStore);
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        await saveAndSync();

        expect(warn).toHaveBeenCalledWith('[HttpSwrDbPlugin] could not reconcile the server response', { collectionName: 'swrHardening', error: new Error(message) });
    });

    it('does not warn about an echo it reconciled', async () => {
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        await saveAndSync();

        expect(warn).not.toHaveBeenCalled();
    });

    it('adds an echoed row the store did not have', async () => {
        translate.mockImplementation(() => [{ id: 'a', name: 'server' }, { id: 'b', name: 'extra' }]);

        await saveAndSync();

        expect(await queryPlugin(swrStore)).toEqual(expect.arrayContaining([{ id: 'b', name: 'extra' }]));
    });

    it('does not warn when the translator finds nothing in the response', async () => {
        translate.mockImplementation(() => null);
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        await saveAndSync();

        expect(warn).not.toHaveBeenCalled();
    });

    it('does not translate the echo of an unseen collection after reading another one', async () => {
        await new Promise<void>(resolve => plugin.query(createQueryEvent(otherSchema), () => resolve()));
        await writeQueueRows(queueStore, [{ id: 'q1', collectionName: 'swrHardening', recordIds: '["a"]', changeKind: 'add', entityJson: '{"id":"a","name":"local"}' }]);

        await plugin.syncNow();

        expect(translate).not.toHaveBeenCalled();
    });
});
