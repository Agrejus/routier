import { describe, expect, it } from '@jest/globals';
import { createSubscriptionGate } from './subscriptionGate';

describe('createSubscriptionGate', () => {
    it('passes each result on while the gate is open', () => {
        const gate = createSubscriptionGate();
        const received: number[] = [];
        const done = gate.whileOpen((result: number) => received.push(result));

        done(1);
        done(2);

        expect(received).toEqual([1, 2]);
    });

    it('drops results once the returned unsubscribe has run', () => {
        const gate = createSubscriptionGate();
        const received: number[] = [];
        const done = gate.whileOpen((result: number) => received.push(result));

        gate.close(() => undefined)();
        done(1);

        expect(received).toEqual([]);
    });

    it('keeps results that landed before the unsubscribe', () => {
        const gate = createSubscriptionGate();
        const received: string[] = [];
        const done = gate.whileOpen((result: string) => received.push(result));
        const unsubscribe = gate.close(() => undefined);

        done('before');
        unsubscribe();
        done('after');

        expect(received).toEqual(['before']);
    });

    it('calls the wrapped unsubscribe each time the returned one runs', () => {
        const gate = createSubscriptionGate();
        let calls = 0;
        const unsubscribe = gate.close(() => { calls += 1; });

        unsubscribe();
        unsubscribe();

        expect(calls).toBe(2);
    });

    it('does not call the wrapped unsubscribe until the returned one runs', () => {
        const gate = createSubscriptionGate();
        let calls = 0;

        gate.close(() => { calls += 1; });

        expect(calls).toBe(0);
    });

    it('closes every callback the gate wrapped', () => {
        const gate = createSubscriptionGate();
        const received: string[] = [];
        const first = gate.whileOpen((result: string) => received.push(`first:${result}`));
        const second = gate.whileOpen((result: string) => received.push(`second:${result}`));

        gate.close(() => undefined)();
        first('a');
        second('b');

        expect(received).toEqual([]);
    });

    it('leaves other gates open when one closes', () => {
        const closed = createSubscriptionGate();
        const open = createSubscriptionGate();
        const received: string[] = [];
        const dropped = closed.whileOpen((result: string) => received.push(`closed:${result}`));
        const kept = open.whileOpen((result: string) => received.push(`open:${result}`));

        closed.close(() => undefined)();
        dropped('a');
        kept('b');

        expect(received).toEqual(['open:b']);
    });

    it('passes an empty result on unchanged', () => {
        const gate = createSubscriptionGate();
        const received: (readonly number[])[] = [];

        gate.whileOpen((result: readonly number[]) => received.push(result))([]);

        expect(received).toEqual([[]]);
    });
});
