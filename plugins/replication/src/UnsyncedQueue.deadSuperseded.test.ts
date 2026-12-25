import { beforeEach, describe, expect, it } from '@jest/globals';
import { uuid } from '@routier/core/utilities';
import { MemoryPlugin } from '@routier/memory-plugin';
import { SUPERSEDED_OP_ID_LIMIT } from './supersededOpIds';
import { UnsyncedQueue, type QueuedChange, type QueuedChangeKind } from './UnsyncedQueue';
import { testSchema, writeQueueRows } from './__tests__/httpTestKit';

const COLLECTION = 'swrHardening';

describe('UnsyncedQueue superseded opIds of dead-lettered rows', () => {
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

    const deadLetterAll = async () => {
        await queue.deadLetter((await queue.getUnsyncedEntitiesForFlush(COLLECTION)).rows);
    };

    const unitsFor = async () => (await queue.getUnsyncedEntitiesForFlush(COLLECTION)).units;

    it('lists a dead row that the newer change will retire (defect #119)', async () => {
        const remove = await enqueue('remove', 'a', 'gone');
        await deadLetterAll();
        const add = await enqueue('add', 'a', 'again');

        const [unit] = await unitsFor();

        expect([unit?.opId, unit?.supersededOpIds]).toEqual([add, [remove]]);
    });

    it('carries the dead row\'s own superseded opIds', async () => {
        const firstRemove = await enqueue('remove', 'a', 'gone');
        const secondRemove = await enqueue('remove', 'a', 'gone again');
        await deadLetterAll();
        await enqueue('add', 'a', 'again');

        expect((await unitsFor())[0]?.supersededOpIds).toEqual([secondRemove, firstRemove]);
    });

    it('lists pending and dead rows newest first', async () => {
        const deadRemove = await enqueue('remove', 'a', 'gone');
        await deadLetterAll();
        const update = await enqueue('update', 'a', 'edited');
        await enqueue('add', 'a', 'again');

        expect((await unitsFor())[0]?.supersededOpIds).toEqual([update, deadRemove]);
    });

    it('does not send the dead row as part of the unit', async () => {
        await enqueue('remove', 'a', 'gone');
        await deadLetterAll();
        const add = await enqueue('add', 'a', 'again');

        const flush = await queue.getUnsyncedEntitiesForFlush(COLLECTION);

        expect([flush.rows.map((row) => row.opId), flush.opIds.removes]).toEqual([[add], []]);
    });

    it('does not list a dead row newer than the change being sent', async () => {
        await enqueue('add', 'a', 'first');
        await enqueue('remove', 'a', 'gone');
        const rows = (await queue.getUnsyncedEntitiesForFlush(COLLECTION)).rows;
        await queue.deadLetter(rows.filter((row) => row.changeKind === 'remove'));

        const [unit] = await unitsFor();

        expect([unit?.kind, unit?.supersededOpIds]).toEqual(['add', []]);
    });

    it('does not list a dead row of another entity', async () => {
        await enqueue('remove', 'b', 'other');
        await deadLetterAll();
        await enqueue('add', 'a', 'again');

        expect((await unitsFor()).map((unit) => unit.supersededOpIds)).toEqual([[]]);
    });

    it('does not list a dead row of another collection with the same ids', async () => {
        await writeQueueRows(queueStore, [{ id: 'elsewhere', collectionName: 'otherCollection', recordIds: '["a"]', changeKind: 'remove', entityJson: '{"id":"a"}', opId: 'op-elsewhere', seq: 1, status: 'dead' }]);
        await enqueue('add', 'a', 'again');

        expect((await unitsFor())[0]?.supersededOpIds).toEqual([]);
    });

    it('lists a legacy dead row with no seq as oldest', async () => {
        await writeQueueRows(queueStore, [{ id: 'legacy', collectionName: COLLECTION, recordIds: '["a"]', changeKind: 'remove', entityJson: '{"id":"a"}', opId: 'op-legacy', status: 'dead' }]);
        const update = await enqueue('update', 'a', 'edited');
        await enqueue('add', 'a', 'again');

        expect((await unitsFor())[0]?.supersededOpIds).toEqual([update, 'op-legacy']);
    });

    it('ignores a legacy dead row with no opId', async () => {
        await writeQueueRows(queueStore, [{ id: 'legacy', collectionName: COLLECTION, recordIds: '["a"]', changeKind: 'remove', entityJson: '{"id":"a"}', status: 'dead' }]);
        await enqueue('add', 'a', 'again');

        expect((await unitsFor())[0]?.supersededOpIds).toEqual([]);
    });

    it('lists nothing for a dead row when only dead rows remain', async () => {
        await enqueue('remove', 'a', 'gone');
        await deadLetterAll();

        expect(await unitsFor()).toEqual([]);
    });

    it('still retires the listed dead row once the change is confirmed', async () => {
        await enqueue('remove', 'a', 'gone');
        await deadLetterAll();
        await enqueue('add', 'a', 'again');

        await queue.removeRows((await queue.getUnsyncedEntitiesForFlush(COLLECTION)).rows);

        expect([await queue.getDeadLetters(), await queue.getPendingCount()]).toEqual([[], 0]);
    });

    it(`keeps at most ${SUPERSEDED_OP_ID_LIMIT} opIds with dead rows included`, async () => {
        const rows = Array.from({ length: SUPERSEDED_OP_ID_LIMIT + 1 }, (_, index) => ({
            id: `dead-${index}`,
            collectionName: COLLECTION,
            recordIds: '["a"]',
            changeKind: 'remove',
            entityJson: '{"id":"a"}',
            opId: `op-dead-${index}`,
            seq: index + 1,
            status: 'dead',
        }));
        await writeQueueRows(queueStore, rows);
        await enqueue('add', 'a', 'again');

        const superseded = (await unitsFor())[0]?.supersededOpIds ?? [];

        expect(superseded).toEqual(rows.map((row) => row.opId).reverse().slice(0, SUPERSEDED_OP_ID_LIMIT));
    });
});
