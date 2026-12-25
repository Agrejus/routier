import { describe, expect, it } from '@jest/globals';
import { s } from '@routier/core/schema';
import { UnknownKeyAdditions } from './additions/UnknownKeyAdditions';
import { isSending, markSending, releaseSending } from './sendingAdditions';
import { UnsavedRow } from './settledChanges';

type Row = { name: string };

const slotOf = (current: Row, state: UnsavedRow<Row>['state'] = 'pending'): UnsavedRow<Row> => ({ current, state, sending: undefined });

const rowsOf = (...slots: UnsavedRow<Row>[]) => new WeakMap<object, UnsavedRow<Row>>(slots.map(slot => [slot.current, slot]));

describe('markSending', () => {
    it('marks a pending row as sending', () => {
        const row = { name: 'a' };
        const rows = rowsOf(slotOf(row));

        markSending(rows, [row]);

        expect(isSending(rows, row)).toBe(true);
    });

    it.each(['saved', 'discarded'] as const)('leaves a %s row unmarked', state => {
        const row = { name: 'a' };
        const rows = rowsOf(slotOf(row, state));

        markSending(rows, [row]);

        expect(isSending(rows, row)).toBe(false);
    });

    it('ignores a row with no slot', () => {
        const row = { name: 'a' };
        const rows = rowsOf();

        markSending(rows, [row]);

        expect(isSending(rows, row)).toBe(false);
    });
});

describe('releaseSending', () => {
    it('clears the mark of a row the save sent', () => {
        const row = { name: 'a' };
        const rows = rowsOf(slotOf(row));
        markSending(rows, [row]);

        releaseSending(rows, [row]);

        expect(isSending(rows, row)).toBe(false);
    });

    it('keeps the mark of a row another save sent', () => {
        const row = { name: 'a' };
        const other = { name: 'b' };
        const rows = rowsOf(slotOf(row), slotOf(other));
        markSending(rows, [row, other]);

        releaseSending(rows, [other]);

        expect(isSending(rows, row)).toBe(true);
    });
});

describe('UnknownKeyAdditions.reindex', () => {
    const schema = s.define('sendingAdditionsRows', {
        id: s.string().key().identity(),
        name: s.string(),
    }).compile();

    const pendingWith = (row: { name: string }) => {
        const additions = new UnknownKeyAdditions(schema);
        additions.set(row);
        row.name = 'edited';

        return additions;
    };

    it('keeps a pinned row under the key it was sent with', () => {
        const row = { name: 'sent' };
        const additions = pendingWith(row);

        additions.reindex(() => true);

        expect(additions.take({ name: 'sent' })).toBe(row);
    });

    it('moves an unpinned row to its current key', () => {
        const row = { name: 'sent' };
        const additions = pendingWith(row);

        additions.reindex(() => false);

        expect(additions.take({ name: 'sent' })).toBeUndefined();
        expect(additions.take({ name: 'edited' })).toBe(row);
    });

    it('keeps the count', () => {
        const additions = pendingWith({ name: 'sent' });
        additions.set({ name: 'other' });

        additions.reindex(() => false);

        expect(additions.size).toBe(2);
    });
});
