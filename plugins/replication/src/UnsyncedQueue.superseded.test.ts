import { beforeEach, describe, expect, it } from '@jest/globals';
import { uuid } from '@routier/core/utilities';
import { MemoryPlugin } from '@routier/memory-plugin';
import { SUPERSEDED_OP_ID_LIMIT } from './supersededOpIds';
import { UnsyncedQueue, type QueuedChange, type QueuedChangeKind } from './UnsyncedQueue';
import { readQueueRows, testSchema, writeQueueRows } from './__tests__/httpTestKit';

const COLLECTION = 'swrHardening';

describe('UnsyncedQueue superseded opIds', () => {
    let queueStore: MemoryPlugin;
    let queue: UnsyncedQueue;

    beforeEach(() => {
        queueStore = new MemoryPlugin(`queue-${uuid(8)}`);
        queue = new UnsyncedQueue(queueStore);
    });

    const enqueue = async (kind: QueuedChangeKind, id: string, name: string): Promise<string> => {
        const change: QueuedChange = { kind, entity: { id, name } };
        await queue.addMany(testSchema, [change]);
        return change.opId ?? '';
    };

    const unitsFor = async () => (await queue.getUnsyncedEntitiesForFlush(COLLECTION)).units;

    it('gives a first change nothing to supersede', async () => {
        await enqueue('update', 'a', 'first');

        expect((await unitsFor()).map((unit) => unit.supersededOpIds)).toEqual([[]]);
        expect((await readQueueRows(queueStore))[0]?.supersededOpIds).toBeUndefined();
    });

    it('carries the opId of the change a newer one of the same kind replaces', async () => {
        const older = await enqueue('update', 'a', 'older');
        const newer = await enqueue('update', 'a', 'newer');

        const [unit] = await unitsFor();

        expect([unit?.opId, unit?.supersededOpIds]).toEqual([newer, [older]]);
    });

    it('carries every replaced opId, newest first, across a chain of edits', async () => {
        const first = await enqueue('update', 'a', 'one');
        const second = await enqueue('update', 'a', 'two');
        await enqueue('update', 'a', 'three');

        expect((await unitsFor())[0]?.supersededOpIds).toEqual([second, first]);
    });

    it('covers the other rows of the entity that the sent change coalesces away', async () => {
        const update = await enqueue('update', 'a', 'edited');
        const remove = await enqueue('remove', 'a', 'edited');

        const [unit] = await unitsFor();

        expect([unit?.kind, unit?.opId, unit?.supersededOpIds]).toEqual(['remove', remove, [update]]);
    });

    it('keeps each entity to its own superseded opIds', async () => {
        const olderA = await enqueue('update', 'a', 'older');
        await enqueue('update', 'a', 'newer');
        await enqueue('update', 'b', 'only');

        const byId = new Map((await unitsFor()).map((unit) => [JSON.stringify(unit.entity), unit.supersededOpIds]));

        expect([byId.get('{"id":"a","name":"newer"}'), byId.get('{"id":"b","name":"only"}')]).toEqual([[olderA], []]);
    });

    it('starts afresh once the replaced change has been confirmed', async () => {
        await enqueue('update', 'a', 'older');
        await queue.removeRows((await queue.getUnsyncedEntitiesForFlush(COLLECTION)).rows);
        await enqueue('update', 'a', 'newer');

        expect((await unitsFor())[0]?.supersededOpIds).toEqual([]);
    });

    it('does not list a change as superseding itself when it is re-enqueued with its own opId', async () => {
        const change: QueuedChange = { kind: 'update', entity: { id: 'a', name: 'same' } };
        await queue.addMany(testSchema, [change]);
        await queue.addMany(testSchema, [{ ...change }]);

        expect((await unitsFor())[0]?.supersededOpIds).toEqual([]);
    });

    it(`keeps only the newest ${SUPERSEDED_OP_ID_LIMIT} superseded opIds`, async () => {
        const opIds: string[] = [];
        for (let edit = 0; edit <= SUPERSEDED_OP_ID_LIMIT + 1; edit++) {
            opIds.push(await enqueue('update', 'a', `edit ${edit}`));
        }

        const superseded = (await unitsFor())[0]?.supersededOpIds ?? [];

        expect(superseded).toEqual(opIds.slice(1, -1).reverse());
        expect(superseded).toHaveLength(SUPERSEDED_OP_ID_LIMIT);
    });

    it('loads and flushes a row stored before the column existed', async () => {
        await writeQueueRows(queueStore, [{ id: 'legacy', collectionName: COLLECTION, recordIds: '["a"]', changeKind: 'update', entityJson: '{"id":"a","name":"legacy"}', opId: 'op-legacy', status: 'pending' }]);

        const [unit] = await unitsFor();

        expect([unit?.opId, unit?.supersededOpIds]).toEqual(['op-legacy', []]);
    });

    it('supersedes a legacy row that a newer change replaces', async () => {
        await writeQueueRows(queueStore, [{ id: `${COLLECTION}\u0000update\u0000["a"]`, collectionName: COLLECTION, recordIds: '["a"]', changeKind: 'update', entityJson: '{"id":"a","name":"legacy"}', opId: 'op-legacy', status: 'pending' }]);
        await enqueue('update', 'a', 'newer');

        expect((await unitsFor())[0]?.supersededOpIds).toEqual(['op-legacy']);
    });

    it('ignores a legacy replaced row that has no opId', async () => {
        await writeQueueRows(queueStore, [{ id: `${COLLECTION}\u0000update\u0000["a"]`, collectionName: COLLECTION, recordIds: '["a"]', changeKind: 'update', entityJson: '{"id":"a","name":"legacy"}', status: 'pending' }]);
        await enqueue('update', 'a', 'newer');

        expect((await unitsFor())[0]?.supersededOpIds).toEqual([]);
    });
});
