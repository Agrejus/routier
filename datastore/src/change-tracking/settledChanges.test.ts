import { describe, expect, it } from '@jest/globals';
import { partitionSent, settleUnsavedRows, UnsavedRow } from './settledChanges';

const first = { id: 'a' };
const second = { id: 'b' };
const third = { id: 'c' };

describe('partitionSent', () => {
    it('settles every item when all were sent', () => {
        expect(partitionSent([first, second], [first, second])).toEqual({ settled: [first, second], remaining: [] });
    });

    it('keeps every item when none was sent', () => {
        expect(partitionSent([first, second], [])).toEqual({ settled: [], remaining: [first, second] });
    });

    it('splits the sent items from the later ones in their order', () => {
        const { settled, remaining } = partitionSent([first, second, third], [third, first]);

        expect(settled).toEqual([first, third]);
        expect(remaining).toEqual([second]);
    });

    it('returns nothing for nothing', () => {
        expect(partitionSent([], [first])).toEqual({ settled: [], remaining: [] });
    });

    it('matches by reference, not by content', () => {
        expect(partitionSent([{ id: 'a' }], [first]).remaining).toHaveLength(1);
    });

    it('settles an item listed twice both times', () => {
        expect(partitionSent([first, first], [first]).settled).toEqual([first, first]);
    });
});

describe('settleUnsavedRows', () => {
    const slot = (current: { id: string }, state: UnsavedRow<{ id: string }>['state'] = 'pending'): UnsavedRow<{ id: string }> => ({ current, state, sending: undefined });

    it('discards every pending slot when nothing is kept', () => {
        const slots = [slot(first), slot(second)];

        expect(settleUnsavedRows(slots, new Set())).toEqual([]);
        expect(slots.map(entry => entry.state)).toEqual(['discarded', 'discarded']);
    });

    it('keeps the pending slot of a kept row and discards the rest', () => {
        const kept = slot(second);
        const slots = [slot(first), kept];

        expect(settleUnsavedRows(slots, new Set([second]))).toEqual([kept]);
        expect(slots.map(entry => entry.state)).toEqual(['discarded', 'pending']);
    });

    it('drops a saved slot and leaves it saved', () => {
        const saved = slot(first, 'saved');

        expect(settleUnsavedRows([saved], new Set([first]))).toEqual([]);
        expect(saved.state).toBe('saved');
    });

    it('drops a discarded slot and leaves it discarded', () => {
        const discarded = slot(first, 'discarded');

        expect(settleUnsavedRows([discarded], new Set([first]))).toEqual([]);
        expect(discarded.state).toBe('discarded');
    });

    it('keeps a pending slot whose kept row is the one it is sending', () => {
        const sending = { ...slot({ id: 'later' }), sending: first };

        expect(settleUnsavedRows([sending], new Set([first]))).toEqual([sending]);
        expect(sending.state).toBe('pending');
    });

    it('discards a sending slot whose sent row is not kept', () => {
        const sending = { ...slot(second), sending: first };

        expect(settleUnsavedRows([sending], new Set([second]))).toEqual([]);
        expect(sending.state).toBe('discarded');
    });

    it('returns nothing for no slots', () => {
        expect(settleUnsavedRows([], new Set([first]))).toEqual([]);
    });
});
