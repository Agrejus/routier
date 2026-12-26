import { describe, expect, it } from '@jest/globals';
import { BulkPersistChanges } from '@routier/core/collections';
import { SaveLifecycle } from './saveLifecycle';

const recorded = () => {
    const calls: string[] = [];
    const lifecycle = new SaveLifecycle();
    lifecycle.listen({ sending: () => calls.push('first sending'), settled: () => calls.push('first settled') });
    lifecycle.listen({ sending: () => calls.push('second sending'), settled: () => calls.push('second settled') });

    return { calls, lifecycle };
};

describe('SaveLifecycle', () => {
    it('tells every listener a save is sending, in order', () => {
        const { calls, lifecycle } = recorded();

        lifecycle.sending(new BulkPersistChanges());

        expect(calls).toEqual(['first sending', 'second sending']);
    });

    it('tells every listener a save settled, in order', () => {
        const { calls, lifecycle } = recorded();

        lifecycle.settled(new BulkPersistChanges());

        expect(calls).toEqual(['first settled', 'second settled']);
    });

    it('passes the changes through', () => {
        const lifecycle = new SaveLifecycle();
        const changes = new BulkPersistChanges();
        const seen: BulkPersistChanges[] = [];
        lifecycle.listen({ sending: sent => seen.push(sent), settled: sent => seen.push(sent) });

        lifecycle.sending(changes);
        lifecycle.settled(changes);

        expect(seen).toEqual([changes, changes]);
        expect(seen[0]).toBe(changes);
    });
});
