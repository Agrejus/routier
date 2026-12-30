import { beforeEach, describe, expect, it } from '@jest/globals';
import { MemoryPlugin } from '@routier/memory-plugin';
import { uuid } from '@routier/core/utilities';
import { UnsyncedQueue, type UnsyncedQueueRow, type UnsyncedQueueStep } from './UnsyncedQueue';
import { readQueueRows, testSchema, writeQueueRows } from './__tests__/httpTestKit';

const COLLECTION = 'swrHardening';

const summary = (rows: UnsyncedQueueRow[]) => rows.map((row) => `${row.changeKind}:${row.recordIds}:${row.status}`).sort();

describe('UnsyncedQueue observer', () => {
    let steps: Array<{ step: UnsyncedQueueStep; rows: string[] }>;
    let queue: UnsyncedQueue;

    beforeEach(() => {
        steps = [];
        queue = new UnsyncedQueue(new MemoryPlugin(`queue-${uuid(8)}`), (step, rows) => steps.push({ step, rows: summary(rows) }));
    });

    it('reports each change to the queue with the rows it left behind', async () => {
        await queue.add(testSchema, { id: 'a', name: 'A' }, 'add');
        const flushed = (await queue.getUnsyncedEntitiesForFlush(COLLECTION)).rows;
        await queue.recordFailedAttempt(flushed);
        await queue.deadLetter(flushed);
        await queue.revive(await queue.getDeadLetters());
        await queue.removeRows(flushed);

        expect(steps).toEqual([
            { step: 'Enqueue', rows: ['add:["a"]:pending'] },
            { step: 'RecordFailure', rows: ['add:["a"]:pending'] },
            { step: 'DeadLetter', rows: ['add:["a"]:dead'] },
            { step: 'Revive', rows: ['add:["a"]:pending'] },
            { step: 'Confirm', rows: [] },
        ]);
    });

    it('reports nothing for reads', async () => {
        await queue.getUnsyncedEntitiesForFlush(COLLECTION);
        await queue.getUnsyncedIdKeys(COLLECTION);
        await queue.getPendingCount();

        expect(steps).toEqual([]);
    });

    it('reports nothing when there is nothing to revive', async () => {
        expect(await queue.revive([])).toBe(0);
        expect(steps).toEqual([]);
    });
});

describe('UnsyncedQueue settling a flush', () => {
    let queueStore: MemoryPlugin;
    let queue: UnsyncedQueue;

    beforeEach(() => {
        queueStore = new MemoryPlugin(`queue-${uuid(8)}`);
        queue = new UnsyncedQueue(queueStore);
    });

    const deadRemove = async (id: string) => {
        await queue.add(testSchema, { id, name: 'Gone' }, 'remove');
        await queue.deadLetter((await queue.getUnsyncedEntitiesForFlush(COLLECTION)).rows);
    };

    it('retires an older dead-lettered change for the same row', async () => {
        await deadRemove('a');
        await queue.add(testSchema, { id: 'a', name: 'Back' }, 'add');

        await queue.removeRows((await queue.getUnsyncedEntitiesForFlush(COLLECTION)).rows);

        expect(await readQueueRows(queueStore)).toEqual([]);
    });

    it('keeps a dead-lettered change for another row', async () => {
        await deadRemove('a');
        await queue.add(testSchema, { id: 'b', name: 'Other' }, 'add');

        await queue.removeRows((await queue.getUnsyncedEntitiesForFlush(COLLECTION)).rows);

        expect(summary(await queue.getDeadLetters())).toEqual(['remove:["a"]:dead']);
    });

    it('keeps a change for the same ids in another collection', async () => {
        await writeQueueRows(queueStore, [{ id: 'other-row', collectionName: 'otherCollection', recordIds: '["a"]', changeKind: 'remove', entityJson: '{}', seq: 1, status: 'dead' }]);
        await queue.add(testSchema, { id: 'a', name: 'Here' }, 'add');

        await queue.removeRows((await queue.getUnsyncedEntitiesForFlush(COLLECTION)).rows);

        expect((await readQueueRows(queueStore)).map((row) => row.id)).toEqual(['other-row']);
    });

    it('keeps a change enqueued after the flush read the queue', async () => {
        await queue.add(testSchema, { id: 'a', name: 'Sent' }, 'add');
        const flushed = (await queue.getUnsyncedEntitiesForFlush(COLLECTION)).rows;
        await queue.add(testSchema, { id: 'a', name: 'Gone' }, 'remove');

        await queue.removeRows(flushed);

        expect(summary(await readQueueRows(queueStore))).toEqual(['remove:["a"]:pending']);
    });

    it('retires a row without a seq as older than the confirmed change', async () => {
        await writeQueueRows(queueStore, [{ id: 'legacy', collectionName: COLLECTION, recordIds: '["a"]', changeKind: 'remove', entityJson: '{}', status: 'dead' }]);
        await queue.add(testSchema, { id: 'a', name: 'New' }, 'add');

        await queue.removeRows((await queue.getUnsyncedEntitiesForFlush(COLLECTION)).rows);

        expect(await readQueueRows(queueStore)).toEqual([]);
    });

    it.each<[string, () => Promise<void>, boolean]>([
        ['nothing changed', async () => undefined, false],
        ['the same row was edited again', async () => queue.add(testSchema, { id: 'a', name: 'Again' }, 'update'), true],
        ['the row was removed afterwards', async () => queue.add(testSchema, { id: 'a', name: 'Sent' }, 'remove'), true],
        ['another row was edited', async () => queue.add(testSchema, { id: 'b', name: 'Other' }, 'update'), false],
    ])('says whether a change is newer than the sent one when %s', async (_label, afterwards, expected) => {
        await queue.add(testSchema, { id: 'a', name: 'Sent' }, 'update');
        const sent = (await queue.getUnsyncedEntitiesForFlush(COLLECTION)).rows;
        await afterwards();

        expect(await queue.hasNewerChange(sent)).toBe(expected);
    });

    it('retires nothing else when the confirmed rows carry no seq', async () => {
        await deadRemove('a');
        await writeQueueRows(queueStore, [{ id: 'unsequenced', collectionName: COLLECTION, recordIds: '["a"]', changeKind: 'update', entityJson: '{"id":"a"}', status: 'pending' }]);

        await queue.removeRows([{ id: 'unsequenced', collectionName: COLLECTION, recordIds: '["a"]', entityJson: '' }]);

        expect(summary(await readQueueRows(queueStore))).toEqual(['remove:["a"]:dead']);
    });
});
