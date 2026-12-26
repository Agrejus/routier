import { expect } from '@jest/globals';
import { MemoryPlugin } from '@routier/memory-plugin';
import { DexiePlugin } from '@routier/dexie-plugin';
import type { IDbPlugin } from '@routier/core/plugins';
import { uuid } from '@routier/core/utilities';
import { describeChart } from '../../../tooling/formal/src/charts/describeChart';
import type { ChartAdapter } from '../../../tooling/formal/src/charts/runPath';
import type { EventOf, StateOf } from '../../../tooling/formal/src/charts/chart';
import { queuedChangeChart } from '../../../tooling/formal/charts/queuedChange';
import { UnsyncedQueue, type UnsyncedQueueRow } from './UnsyncedQueue';
import { testSchema } from './__tests__/httpTestKit';

const ENTITY_ID = 'e1';
const ENTITY_KEY = JSON.stringify([ENTITY_ID]);

type Subject = {
    queue: UnsyncedQueue;
    version: number;
    inFlight: UnsyncedQueueRow[] | null;
};

const enqueueEdit = async (subject: Subject) => {
    subject.version += 1;
    const entity = { id: ENTITY_ID, name: `v${subject.version}` };
    await subject.queue.addMany(testSchema, [{ kind: 'update', entity, payload: entity }]);
};

const settle = async (subject: Subject, send: (rows: UnsyncedQueueRow[]) => Promise<unknown>) => {
    await send(subject.inFlight ?? []);
    subject.inFlight = null;
};

const pendingRows = async (subject: Subject) => (await subject.queue.getUnsyncedEntitiesForFlush(testSchema.collectionName)).rows;

const expectNothingQueued = async (subject: Subject) => {
    expect(await subject.queue.getPendingCount()).toBe(0);
    expect(await subject.queue.getDeadLetters()).toEqual([]);
    expect(subject.inFlight).toBeNull();
};

const expectOnePendingRow = async (subject: Subject) => {
    const rows = await pendingRows(subject);
    expect(rows).toHaveLength(1);
    expect(await subject.queue.getDeadLetters()).toEqual([]);
    expect(await subject.queue.getUnsyncedIdKeys(testSchema.collectionName)).toEqual(new Set([ENTITY_KEY]));
    return rows[0];
};

const expectInFlight = async (subject: Subject, sameRevision: boolean) => {
    const row = await expectOnePendingRow(subject);
    expect(subject.inFlight).not.toBeNull();
    expect(subject.inFlight?.[0]?.revision === row?.revision).toBe(sameRevision);
};

const queueOver = (store: () => IDbPlugin): ChartAdapter<StateOf<typeof queuedChangeChart>, EventOf<typeof queuedChangeChart>, Subject> => ({
    start: () => ({ queue: new UnsyncedQueue(store()), version: 0, inFlight: null }),
    stop: () => undefined,
    events: {
        ENQUEUE: enqueueEdit,
        EDIT: enqueueEdit,
        FLUSH: async subject => {
            subject.inFlight = await pendingRows(subject);
        },
        CONFIRM: subject => settle(subject, rows => subject.queue.removeRows(rows)),
        FAIL: subject => settle(subject, rows => subject.queue.recordFailedAttempt(rows)),
        REJECT: subject => settle(subject, rows => subject.queue.deadLetter(rows)),
        REVIVE: async subject => {
            await subject.queue.revive(await subject.queue.getDeadLetters());
        },
        RETIRE: async subject => {
            const removal = { kind: 'remove' as const, entity: { id: ENTITY_ID, name: `v${subject.version}` } };
            await subject.queue.addMany(testSchema, [removal]);
            await subject.queue.removeMany(testSchema, [removal]);
        },
    },
    states: {
        idle: expectNothingQueued,
        confirmed: expectNothingQueued,
        retired: expectNothingQueued,
        queued: async subject => {
            const row = await expectOnePendingRow(subject);
            expect(row?.attempts).toBe(0);
            expect(subject.inFlight).toBeNull();
        },
        retrying: async subject => {
            const row = await expectOnePendingRow(subject);
            expect(row?.attempts).toBeGreaterThan(0);
            expect(subject.inFlight).toBeNull();
        },
        sending: subject => expectInFlight(subject, true),
        superseded: subject => expectInFlight(subject, false),
        deadLettered: async subject => {
            expect(await subject.queue.getPendingCount()).toBe(0);
            expect(await subject.queue.getUnsyncedIdKeys(testSchema.collectionName)).toEqual(new Set());
            expect(await subject.queue.getDeadIdKeys(testSchema.collectionName)).toEqual(new Set([ENTITY_KEY]));
            expect(subject.inFlight).toBeNull();
        },
    },
});

describeChart('UnsyncedQueue over a memory store', queuedChangeChart, queueOver(() => new MemoryPlugin(`queued-change-${uuid(8)}`)));

describeChart('UnsyncedQueue over a Dexie store', queuedChangeChart, queueOver(() => new DexiePlugin(`queued-change-${uuid(8)}`)));
