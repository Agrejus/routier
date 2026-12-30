import { describe, expect, it } from '@jest/globals';
import { s } from '@routier/core/schema';
import { UnknownKeyAdditions } from './additions/UnknownKeyAdditions';
import { isSending, markSending, releaseSending, updatedWhileSending } from './sendingAdditions';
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

const noReplace = () => undefined;

describe('releaseSending', () => {
    it('clears the mark of a row the save sent', () => {
        const row = { name: 'a' };
        const rows = rowsOf(slotOf(row));
        markSending(rows, [row]);

        releaseSending(rows, [row], noReplace);

        expect(isSending(rows, row)).toBe(false);
    });

    it('keeps the mark of a row another save sent', () => {
        const row = { name: 'a' };
        const other = { name: 'b' };
        const rows = rowsOf(slotOf(row), slotOf(other));
        markSending(rows, [row, other]);

        releaseSending(rows, [other], noReplace);

        expect(isSending(rows, row)).toBe(true);
    });

    it('puts back the latest value of a pending row updated while sending', () => {
        const row = { name: 'a' };
        const slot = slotOf(row);
        const rows = rowsOf(slot);
        const replaced: [Row, Row][] = [];
        markSending(rows, [row]);
        slot.current = { name: 'b' };

        releaseSending(rows, [row], (sent, current) => replaced.push([sent, current]));

        expect(replaced).toEqual([[row, slot.current]]);
    });

    it.each<[string, UnsavedRow<Row>['state'], boolean]>([
        ['a pending row not updated', 'pending', false],
        ['a saved row updated', 'saved', true],
    ])('puts nothing back for %s', (_, state, updated) => {
        const row = { name: 'a' };
        const slot = slotOf(row);
        const rows = rowsOf(slot);
        const replaced: Row[] = [];
        markSending(rows, [row]);
        slot.state = state;
        slot.current = updated ? { name: 'b' } : row;

        releaseSending(rows, [row], sent => replaced.push(sent));

        expect(replaced).toEqual([]);
    });

    it('puts nothing back for a row it did not mark', () => {
        const row = { name: 'a' };
        const slot = slotOf(row);
        const replaced: Row[] = [];
        slot.current = { name: 'b' };

        releaseSending(rowsOf(slot), [row], sent => replaced.push(sent));

        expect(replaced).toEqual([]);
    });
});

describe('updatedWhileSending', () => {
    it('is the latest value of a row updated since it was sent', () => {
        const row = { name: 'a' };
        const slot = slotOf(row);
        slot.current = { name: 'b' };

        expect(updatedWhileSending(slot, row)).toBe(slot.current);
    });

    it('is undefined for a row not updated', () => {
        const row = { name: 'a' };

        expect(updatedWhileSending(slotOf(row), row)).toBeUndefined();
    });

    it('is undefined for a row with no slot', () => {
        expect(updatedWhileSending(undefined, { name: 'a' })).toBeUndefined();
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
