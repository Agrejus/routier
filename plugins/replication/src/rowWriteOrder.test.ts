import { describe, expect, it } from '@jest/globals';
import { RowWriteOrder } from './rowWriteOrder';

type Gate = { readonly promise: Promise<string>; readonly open: (value: string) => void; readonly fail: (error: Error) => void };

const gate = (): Gate => {
    let open: (value: string) => void = () => undefined;
    let fail: (error: Error) => void = () => undefined;
    const promise = new Promise<string>((resolve, reject) => {
        open = resolve;
        fail = reject;
    });
    return { promise, open, fail };
};

const flush = () => new Promise(resolve => setImmediate(resolve));

describe('RowWriteOrder', () => {
    it('starts a write at once when no earlier write holds its rows', () => {
        const order = new RowWriteOrder();
        const started: string[] = [];

        void order.run(['a'], () => {
            started.push('first');
            return Promise.resolve('first');
        });

        expect(started).toEqual(['first']);
    });

    it('starts a write with no rows at once, even while other writes are pending', () => {
        const order = new RowWriteOrder();
        const started: string[] = [];
        const held = gate();

        void order.run(['a'], () => held.promise);
        void order.run([], () => {
            started.push('keyless');
            return Promise.resolve('keyless');
        });

        expect(started).toEqual(['keyless']);
    });

    it('runs two writes with no rows side by side', async () => {
        const order = new RowWriteOrder();
        const started: string[] = [];
        const first = gate();

        void order.run([], () => {
            started.push('first');
            return first.promise;
        });
        void order.run([], () => {
            started.push('second');
            return Promise.resolve('second');
        });
        await flush();

        expect(started).toEqual(['first', 'second']);
    });

    it('holds a second write of one row until the first settles', async () => {
        const order = new RowWriteOrder();
        const started: string[] = [];
        const first = gate();

        void order.run(['a'], () => {
            started.push('first');
            return first.promise;
        });
        const second = order.run(['a'], () => {
            started.push('second');
            return Promise.resolve('second');
        });
        await flush();

        expect(started).toEqual(['first']);

        first.open('first');

        await expect(second).resolves.toBe('second');
        expect(started).toEqual(['first', 'second']);
    });

    it('runs writes of different rows side by side', async () => {
        const order = new RowWriteOrder();
        const started: string[] = [];
        const first = gate();

        void order.run(['a'], () => {
            started.push('a');
            return first.promise;
        });
        void order.run(['b'], () => {
            started.push('b');
            return Promise.resolve('b');
        });
        await flush();

        expect(started).toEqual(['a', 'b']);
    });

    it('keeps three writes of one row in the order they were asked for', async () => {
        const order = new RowWriteOrder();
        const finished: string[] = [];
        const gates = [gate(), gate(), gate()];

        const writes = gates.map(held => order.run(['a'], () => held.promise.then(value => {
            finished.push(value);
            return value;
        })));

        gates[2].open('third');
        gates[1].open('second');
        gates[0].open('first');
        await Promise.all(writes);

        expect(finished).toEqual(['first', 'second', 'third']);
    });

    it('holds a write of two rows until each earlier write of either row settles', async () => {
        const order = new RowWriteOrder();
        const started: string[] = [];
        const onA = gate();
        const onB = gate();

        void order.run(['a'], () => onA.promise);
        void order.run(['b'], () => onB.promise);
        const both = order.run(['a', 'b'], () => {
            started.push('both');
            return Promise.resolve('both');
        });

        onA.open('a');
        await flush();
        expect(started).toEqual([]);

        onB.open('b');
        await expect(both).resolves.toBe('both');
        expect(started).toEqual(['both']);
    });

    it('still runs the next write of a row after the earlier write rejects', async () => {
        const order = new RowWriteOrder();
        const first = gate();

        const failed = order.run(['a'], () => first.promise);
        const next = order.run(['a'], () => Promise.resolve('next'));
        first.fail(new Error('mirror refused'));

        await expect(failed).rejects.toThrow('mirror refused');
        await expect(next).resolves.toBe('next');
    });

    it('passes a rejected write back to its own caller only', async () => {
        const order = new RowWriteOrder();

        const failed = order.run(['a'], () => Promise.reject(new Error('mirror refused')));
        const next = order.run(['a'], () => Promise.resolve('next'));

        await expect(failed).rejects.toThrow('mirror refused');
        await expect(next).resolves.toBe('next');
    });

    it('forgets a row once its last write settles, so the next write starts at once', async () => {
        const order = new RowWriteOrder();
        const started: string[] = [];

        await order.run(['a'], () => Promise.resolve('first'));
        await order.run(['a'], () => Promise.reject(new Error('refused'))).catch(() => 'refused');
        await flush();

        void order.run(['a'], () => {
            started.push('later');
            return Promise.resolve('later');
        });

        expect(started).toEqual(['later']);
    });

    it('keeps holding a row when an older write settles while a newer write of it is pending', async () => {
        const order = new RowWriteOrder();
        const started: string[] = [];
        const first = gate();
        const second = gate();

        void order.run(['a'], () => first.promise);
        void order.run(['a'], () => {
            started.push('second');
            return second.promise;
        });
        first.open('first');
        await flush();
        void order.run(['a'], () => {
            started.push('third');
            return Promise.resolve('third');
        });
        await flush();

        expect(started).toEqual(['second']);

        second.open('second');
        await flush();

        expect(started).toEqual(['second', 'third']);
    });

    it('treats a row listed twice in one write as one row', async () => {
        const order = new RowWriteOrder();

        await expect(order.run(['a', 'a'], () => Promise.resolve('once'))).resolves.toBe('once');
        await flush();

        const started: string[] = [];
        void order.run(['a'], () => {
            started.push('later');
            return Promise.resolve('later');
        });

        expect(started).toEqual(['later']);
    });
});
