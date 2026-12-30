import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { BulkPersistResult } from '@routier/core/collections';
import type { DbPluginBulkPersistEvent, DbPluginQueryEvent, ITranslatedValue } from '@routier/core/plugins';
import { PluginEventResult } from '@routier/core/results';
import type { PluginEventCallbackPartialResult, PluginEventCallbackResult } from '@routier/core/results';
import { MemoryPlugin } from '@routier/memory-plugin';
import { logger, uuid } from '@routier/core/utilities';
import { UnsyncedQueue, type UnsyncedQueueRow } from './UnsyncedQueue';
import { readQueueRows, testSchema, writeQueueRows } from './__tests__/httpTestKit';

const COLLECTION = 'swrHardening';
const IDS = '["a"]';
const entity = { id: 'a', name: 'A' };
const rowIdOf = (kind: string) => `${COLLECTION}\u0000${kind}\u0000${IDS}`;

const row = (id: string, changeKind: string, extra: Partial<UnsyncedQueueRow> = {}): UnsyncedQueueRow => ({
    id,
    collectionName: COLLECTION,
    recordIds: IDS,
    changeKind,
    entityJson: JSON.stringify(entity),
    ...extra,
});

const queryFailure = new Error('store offline');
const persistFailure = new Error('disk full');

class FailingStore extends MemoryPlugin {
    override query<TRoot extends {}, TShape = TRoot>(event: DbPluginQueryEvent<TRoot, TShape>, done: PluginEventCallbackResult<ITranslatedValue<TShape>>): void {
        done(PluginEventResult.error(event.id, queryFailure));
    }

    override bulkPersist(event: DbPluginBulkPersistEvent, done: PluginEventCallbackPartialResult<BulkPersistResult>): void {
        done(PluginEventResult.error(event.id, persistFailure));
    }
}

describe('UnsyncedQueue retiring superseded rows', () => {
    let queueStore: MemoryPlugin;
    let queue: UnsyncedQueue;

    beforeEach(() => {
        queueStore = new MemoryPlugin(`retire-queue-${uuid(8)}`);
        queue = new UnsyncedQueue(queueStore);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    const remainingIds = async () => (await readQueueRows(queueStore)).map(stored => stored.id).sort();

    describe('after a flush is confirmed', () => {
        it('retires an older row when a flushed row has no seq', async () => {
            const legacy = row('legacy', 'add');
            const update = row('update', 'update', { seq: 10 });
            await writeQueueRows(queueStore, [legacy, update, row('remove', 'remove', { seq: 7 })]);

            await queue.removeRows([legacy, update]);

            expect(await remainingIds()).toEqual([]);
        });

        it('retires up to the newest flushed seq', async () => {
            const newer = row('update', 'update', { seq: 10 });
            const older = row('add', 'add', { seq: 5 });
            await writeQueueRows(queueStore, [newer, older, row('remove', 'remove', { seq: 7 })]);

            await queue.removeRows([newer, older]);

            expect(await remainingIds()).toEqual([]);
        });

        it('retires a row enqueued at the flushed seq', async () => {
            const update = row('update', 'update', { seq: 10 });
            await writeQueueRows(queueStore, [update, row('remove', 'remove', { seq: 10 })]);

            await queue.removeRows([update]);

            expect(await remainingIds()).toEqual([]);
        });

        it('removes a flushed row that was read without a revision', async () => {
            await writeQueueRows(queueStore, [row('add', 'add', { revision: 'r1' })]);

            await queue.removeRows([row('add', 'add')]);

            expect(await remainingIds()).toEqual([]);
        });

        it('logs a flushed row it keeps because it was overwritten', async () => {
            const debug = jest.spyOn(logger, 'debug').mockImplementation(() => undefined);
            await writeQueueRows(queueStore, [row('add', 'add', { revision: 'r2' })]);

            await queue.removeRows([row('add', 'add', { revision: 'r1' })]);

            expect(debug).toHaveBeenCalledWith('[UnsyncedQueue] skip dequeue; row was overwritten while flushing', { rowId: 'add' });
        });
    });

    describe('after changes are confirmed by key', () => {
        it('retires an older row when a confirmed change has no seq', async () => {
            await writeQueueRows(queueStore, [row('remove', 'remove', { seq: 7 })]);

            await queue.removeMany(testSchema, [{ kind: 'add', entity }, { kind: 'update', entity, seq: 10 }]);

            expect(await remainingIds()).toEqual([]);
        });

        it('retires up to the newest confirmed seq', async () => {
            await writeQueueRows(queueStore, [row('remove', 'remove', { seq: 7 })]);

            await queue.removeMany(testSchema, [{ kind: 'update', entity, seq: 10 }, { kind: 'add', entity, seq: 5 }]);

            expect(await remainingIds()).toEqual([]);
        });

        it('retires a row enqueued at the confirmed seq', async () => {
            await writeQueueRows(queueStore, [row('remove', 'remove', { seq: 10 })]);

            await queue.removeMany(testSchema, [{ kind: 'update', entity, seq: 10 }]);

            expect(await remainingIds()).toEqual([]);
        });

        it('logs a row it retires', async () => {
            const debug = jest.spyOn(logger, 'debug').mockImplementation(() => undefined);
            await writeQueueRows(queueStore, [row('remove', 'remove', { seq: 7 })]);

            await queue.removeMany(testSchema, [{ kind: 'update', entity, seq: 10 }]);

            expect(debug).toHaveBeenCalledWith('[UnsyncedQueue] retiring a change superseded by a confirmed one', { rowId: 'remove' });
        });

        it('logs a confirmed row it keeps because it was overwritten', async () => {
            const debug = jest.spyOn(logger, 'debug').mockImplementation(() => undefined);
            await writeQueueRows(queueStore, [row(rowIdOf('add'), 'add', { revision: 'r2' })]);

            await queue.removeMany(testSchema, [{ kind: 'add', entity, revision: 'r1' }]);

            expect(debug).toHaveBeenCalledWith('[UnsyncedQueue] skip dequeue; row was overwritten by a newer local edit', { rowId: rowIdOf('add') });
        });
    });
});

describe('UnsyncedQueue enqueue details', () => {
    let queueStore: MemoryPlugin;
    let queue: UnsyncedQueue;

    beforeEach(() => {
        queueStore = new MemoryPlugin(`enqueue-queue-${uuid(8)}`);
        queue = new UnsyncedQueue(queueStore);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('does not tell the observer about an empty enqueue', async () => {
        const observer = jest.fn();
        const observed = new UnsyncedQueue(queueStore, observer);

        await observed.addMany(testSchema, []);

        expect(observer).not.toHaveBeenCalled();
    });

    it('stores no payload for a change without one', async () => {
        await queue.addMany(testSchema, [{ kind: 'add', entity }]);

        expect((await readQueueRows(queueStore)).map(stored => stored.payloadJson)).toEqual([undefined]);
    });

    it("keeps a re-enqueued add's own base", async () => {
        await queue.addMany(testSchema, [{ kind: 'add', entity, base: { name: 'old' } }]);
        await queue.addMany(testSchema, [{ kind: 'add', entity, base: { name: 'new' } }]);

        expect((await readQueueRows(queueStore)).map(stored => stored.baseJson)).toEqual(['{"name":"new"}']);
    });

    it('does not warn about an update row that carries no payload', async () => {
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        await writeQueueRows(queueStore, [row('update', 'update')]);

        await queue.getUnsyncedEntitiesForFlush(COLLECTION);

        expect(warn).not.toHaveBeenCalled();
    });

    it.each<[string, 'updates' | 'removes']>([
        ['update', 'updates'],
        ['remove', 'removes'],
    ])('sends an empty opId for a legacy %s row', async (changeKind, list) => {
        await writeQueueRows(queueStore, [row('legacy', changeKind)]);

        expect((await queue.getUnsyncedEntitiesForFlush(COLLECTION)).opIds[list]).toEqual(['']);
    });

    it('warns with the entity key when a row cannot be parsed', async () => {
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        await writeQueueRows(queueStore, [row('broken', 'add', { entityJson: '{not json' })]);

        await queue.getUnsyncedEntitiesForFlush(COLLECTION);

        expect(warn).toHaveBeenCalledWith('[UnsyncedQueue] failed to parse entityJson', { collectionName: COLLECTION, recordIds: IDS });
    });

    it('revives nothing that is not dead', async () => {
        const pending = row('pending', 'add', { status: 'pending', attempts: 3 });
        await writeQueueRows(queueStore, [pending]);

        expect(await queue.revive([pending])).toBe(0);
    });

    it('leaves a pending row alone when asked to revive it', async () => {
        const pending = row('pending', 'add', { status: 'pending', attempts: 3 });
        await writeQueueRows(queueStore, [pending]);

        await queue.revive([pending]);

        expect((await readQueueRows(queueStore)).map(stored => stored.attempts)).toEqual([3]);
    });
});

describe('UnsyncedQueue over a failing store', () => {
    let warn: ReturnType<typeof jest.spyOn>;
    const queue = new UnsyncedQueue(new FailingStore(`failing-queue-${uuid(8)}`));

    beforeEach(() => {
        warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('warns with the error when the store cannot be read', async () => {
        await queue.getPendingCount();

        expect(warn).toHaveBeenCalledWith('[UnsyncedQueue] store query failed', { error: queryFailure });
    });

    it('warns with the error and event when the store cannot be written', async () => {
        await queue.addMany(testSchema, [{ kind: 'add', entity }]).catch(() => undefined);

        expect(warn).toHaveBeenCalledWith('[UnsyncedQueue] store bulkPersist failed', { error: persistFailure, eventId: expect.any(String) });
    });
});
