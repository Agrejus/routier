import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { BulkPersistResult } from '@routier/core/collections';
import type { DbPluginBulkPersistEvent } from '@routier/core/plugins';
import { PluginEventResult } from '@routier/core/results';
import type { PluginEventCallbackPartialResult } from '@routier/core/results';
import { logger, uuid } from '@routier/core/utilities';
import { MemoryPlugin } from '@routier/memory-plugin';
import { HttpSwrDbPlugin, type HttpSwrDbPluginOptions } from './HttpSwrDbPlugin';
import { destroyEvent, installFetchMock, persistPlugin, waitFor, writeQueueRows } from './__tests__/httpTestKit';

const persistFailure = new Error('queue is read-only');

class LockableStore extends MemoryPlugin {
    locked = false;

    override bulkPersist(event: DbPluginBulkPersistEvent, done: PluginEventCallbackPartialResult<BulkPersistResult>): void {
        if (this.locked) {
            done(PluginEventResult.error(event.id, persistFailure));
            return;
        }

        super.bulkPersist(event, done);
    }
}

type Listener = (event: Event) => void;

describe('HttpSwrDbPlugin lifecycle', () => {
    let http: ReturnType<typeof installFetchMock>;
    let queueStore: LockableStore;
    let plugin: HttpSwrDbPlugin | null;
    const target = new EventTarget();
    const added: Array<[string, Listener]> = [];
    const removed: Array<[string, Listener]> = [];

    beforeEach(() => {
        http = installFetchMock();
        queueStore = new LockableStore(`queue-${uuid(8)}`);
        plugin = null;
        added.length = 0;
        removed.length = 0;
        Object.assign(globalThis, {
            addEventListener: (type: string, listener: Listener) => {
                added.push([type, listener]);
                target.addEventListener(type, listener);
            },
            removeEventListener: (type: string, listener: Listener) => {
                removed.push([type, listener]);
                target.removeEventListener(type, listener);
            },
        });
    });

    afterEach(async () => {
        jest.restoreAllMocks();
        Reflect.deleteProperty(globalThis, 'addEventListener');
        Reflect.deleteProperty(globalThis, 'removeEventListener');
        const current = plugin;
        if (current != null) {
            await new Promise<void>(resolve => current.destroy(destroyEvent(), () => resolve()));
        }
    });

    const create = (options: Partial<HttpSwrDbPluginOptions>) => {
        const created = new HttpSwrDbPlugin(new MemoryPlugin(`swr-${uuid(8)}`), {
            getUrl: collection => `https://api.test/${collection}`,
            unsyncedQueueStore: queueStore,
            postOnPersist: false,
            ...options,
        });
        plugin = created;
        return created;
    };

    const seedAndLock = async () => {
        await writeQueueRows(queueStore, [{ id: 'q1', collectionName: 'swrHardening', recordIds: '["a"]', changeKind: 'add', entityJson: '{"id":"a","name":"A"}' }]);
        queueStore.locked = true;
    };

    it('stops listening for connectivity when destroyed', async () => {
        const created = create({ autoSync: { delayMs: 60_000 } });

        await new Promise<void>(resolve => created.destroy(destroyEvent(), () => resolve()));
        plugin = null;

        expect(removed).toEqual([['online', added[0]?.[1]]]);
    });

    it('warns when the flush started by connectivity fails', async () => {
        create({ autoSync: { delayMs: 60_000, minIntervalMs: 0 } });
        await seedAndLock();
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        target.dispatchEvent(new Event('online'));

        await waitFor(() => warn.mock.calls.some(([message]) => message === '[HttpSwrDbPlugin] online flush failed'), 'the online flush to fail');
        expect(warn).toHaveBeenCalledWith('[HttpSwrDbPlugin] online flush failed', { error: persistFailure });
    });

    it('warns when a background flush fails', async () => {
        await seedAndLock();
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        create({ autoSync: { delayMs: 5, minIntervalMs: 0 } });

        await waitFor(() => warn.mock.calls.some(([message]) => message === '[HttpSwrDbPlugin] background flushUnsynced failed'), 'the background flush to fail');
        expect(warn).toHaveBeenCalledWith('[HttpSwrDbPlugin] background flushUnsynced failed', { error: persistFailure });
    });

    it('sends nothing when destroyed while a flush waits out the minimum interval', async () => {
        const created = create({ autoSync: { delayMs: 60_000, minIntervalMs: 200 } });
        await persistPlugin(created, { adds: [{ id: 'a', name: 'First' }] });
        await created.syncNow();
        await persistPlugin(created, { adds: [{ id: 'b', name: 'Second' }] });

        const waiting = created.syncNow();
        await new Promise<void>(resolve => created.destroy(destroyEvent(), () => resolve()));
        plugin = null;

        expect([await waiting, http.posts.length]).toEqual([{ sent: 0, failed: 0, rejected: 0, resolved: 0 }, 1]);
    });
});
