import { expect, jest } from '@jest/globals';
import { describeChart } from '../../../tooling/formal/src/charts/describeChart';
import { keptConnectionChart } from '../../../tooling/formal/charts/keptConnection';
import { createConnections, IDLE_CLOSE_MS, type SqliteConnections } from './connections';
import type { SqliteConnection } from './drivers/types';

type Held<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void };

const held = <T>(): Held<T> => {
    let resolve: (value: T) => void = () => undefined;
    let reject: (error: Error) => void = () => undefined;
    const promise = new Promise<T>((onResolve, onReject) => {
        resolve = onResolve;
        reject = onReject;
    });
    return { promise, resolve, reject };
};

type FakeConnection = SqliteConnection & { closeRequested: boolean; closed: boolean };

type Subject = {
    connections: SqliteConnections;
    opened: FakeConnection[];
    pendingOpens: Held<SqliteConnection>[];
    pendingCloses: Held<void>[];
    work: { done: Held<void>; using: Promise<void>; connection: SqliteConnection | null } | null;
};

const settle = () => new Promise<void>(resolve => setImmediate(resolve));

const fakeConnection = (subject: Subject): FakeConnection => {
    const connection: FakeConnection = {
        closeRequested: false,
        closed: false,
        all: async () => [],
        run: async (): Promise<void> => undefined,
        close: () => {
            connection.closeRequested = true;
            const closing = held<void>();
            subject.pendingCloses.push(closing);
            return closing.promise.then(() => {
                connection.closed = true;
            });
        },
    };
    return connection;
};

const startSubject = (): Subject => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const pendingOpens: Held<SqliteConnection>[] = [];
    const connections = createConnections('writer-reader', () => {
        const opening = held<SqliteConnection>();
        pendingOpens.push(opening);
        return opening.promise;
    });
    return { connections, opened: [], pendingOpens, pendingCloses: [], work: null };
};

const use = async (subject: Subject) => {
    const done = held<void>();
    const work: NonNullable<Subject['work']> = { done, connection: null, using: Promise.resolve() };
    work.using = subject.connections.read(async connection => {
        work.connection = connection;
        await done.promise;
    }).catch((): void => undefined);
    subject.work = work;
    await settle();
};

const endWork = async (subject: Subject, end: (work: Held<void>) => void) => {
    const work = subject.work;
    if (work != null) {
        end(work.done);
        await work.using;
    }
    subject.work = null;
    await settle();
};

const latest = (subject: Subject) => subject.opened[subject.opened.length - 1];

const expectEveryConnectionReleased = (subject: Subject) => {
    expect(subject.opened.every(connection => connection.closeRequested)).toBe(true);
};

const expectLatestClosing = (subject: Subject) => {
    expect(latest(subject)).toMatchObject({ closeRequested: true, closed: false });
    expect(subject.pendingOpens).toHaveLength(0);
};

const expectLatestOpen = (subject: Subject) => {
    expect(latest(subject)).toMatchObject({ closeRequested: false });
    expect(subject.pendingOpens).toHaveLength(0);
};

describeChart('the read lane of a writer-reader pair', keptConnectionChart, {
    start: startSubject,
    stop: () => {
        jest.useRealTimers();
    },
    events: {
        USE: use,
        OPENED: async subject => {
            const connection = fakeConnection(subject);
            subject.opened.push(connection);
            subject.pendingOpens.shift()?.resolve(connection);
            await settle();
        },
        OPEN_FAILED: async subject => {
            subject.pendingOpens.shift()?.reject(new Error('cannot open'));
            await endWork(subject, () => undefined);
        },
        FINISH: subject => endWork(subject, work => work.resolve()),
        FAIL: subject => endWork(subject, work => work.reject(new Error('statement failed'))),
        IDLE_TIMEOUT: async () => {
            jest.advanceTimersByTime(IDLE_CLOSE_MS);
            await settle();
        },
        CLOSE: async subject => {
            void subject.connections.close();
            await settle();
        },
        CLOSED: async subject => {
            for (const closing of subject.pendingCloses.splice(0)) {
                closing.resolve();
            }
            await settle();
        },
    },
    states: {
        closed: subject => {
            expect(subject.pendingOpens).toHaveLength(0);
            expect(subject.work).toBeNull();
            expectEveryConnectionReleased(subject);
        },
        opening: subject => {
            expect(subject.pendingOpens).toHaveLength(1);
            expect(subject.work?.connection).toBeNull();
            expectEveryConnectionReleased(subject);
        },
        open: subject => {
            expectLatestOpen(subject);
            expect(subject.work?.connection).toBe(latest(subject));
        },
        idle: subject => {
            expectLatestOpen(subject);
            expect(subject.work).toBeNull();
            expect(jest.getTimerCount()).toBe(1);
        },
        closing: subject => {
            expectLatestClosing(subject);
            expect(subject.work).toBeNull();
        },
        draining: subject => {
            expectLatestClosing(subject);
            expect(subject.work?.connection).toBe(latest(subject));
        },
    },
});
