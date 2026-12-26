import { describe, expect, it } from '@jest/globals';
import { boundedOpIds, decodeOpIds, encodeOpIds, inheritedOpIds, SUPERSEDED_OP_ID_LIMIT, supersededByWinner, supersededMeta } from './supersededOpIds';

describe('superseded opId storage', () => {
    it.each([
        [['a'], 'a'],
        [['a', 'b', 'c'], 'a\u0000b\u0000c'],
    ])('round-trips %j', (opIds, encoded) => {
        expect([encodeOpIds(opIds), decodeOpIds(encoded)]).toEqual([encoded, opIds]);
    });

    it('stores nothing for an empty list', () => {
        expect(encodeOpIds([])).toBeUndefined();
    });

    it.each([
        [undefined, []],
        ['', []],
        ['a\u0000\u0000b\u0000', ['a', 'b']],
    ])('decodes %j to %j', (encoded, opIds) => {
        expect(decodeOpIds(encoded)).toEqual(opIds);
    });
});

describe('boundedOpIds', () => {
    it('drops blanks, repeats and the change itself, keeping order', () => {
        expect(boundedOpIds(['b', '', 'own', 'a', 'b'], 'own')).toEqual(['b', 'a']);
    });

    it('keeps everything when the change has no opId', () => {
        expect(boundedOpIds(['a', 'b'], undefined)).toEqual(['a', 'b']);
    });

    it(`keeps the first ${SUPERSEDED_OP_ID_LIMIT}`, () => {
        const opIds = Array.from({ length: SUPERSEDED_OP_ID_LIMIT + 1 }, (_, index) => `op-${index}`);

        expect(boundedOpIds(opIds, undefined)).toEqual(opIds.slice(0, SUPERSEDED_OP_ID_LIMIT));
    });
});

describe('inheritedOpIds', () => {
    it('inherits nothing when no row is replaced', () => {
        expect(inheritedOpIds(undefined, 'own')).toBeUndefined();
    });

    it('puts the replaced opId before the ones it already superseded', () => {
        expect(inheritedOpIds({ opId: 'old', supersededOpIds: 'older\u0000oldest' }, 'own')).toBe('old\u0000older\u0000oldest');
    });

    it('inherits nothing from a replaced row with no opId and no list', () => {
        expect(inheritedOpIds({}, 'own')).toBeUndefined();
    });
});

describe('supersededByWinner', () => {
    it('lists the other rows newest first, with every row\'s own list, and not the winner', () => {
        const oldest = { opId: 'add', seq: 1, supersededOpIds: 'earlier-add' };
        const winner = { opId: 'remove', seq: 3, supersededOpIds: 'earlier-remove' };
        const middle = { opId: 'update', seq: 2 };

        expect(supersededByWinner([oldest, winner, middle], winner, [])).toEqual(['earlier-remove', 'update', 'add', 'earlier-add']);
    });

    it('sorts a row with no seq as oldest', () => {
        const winner = { opId: 'new', seq: 5 };

        expect(supersededByWinner([{ opId: 'legacy' }, winner, { opId: 'mid', seq: 4 }], winner, [])).toEqual(['mid', 'legacy']);
    });

    it('supersedes nothing for a lone row', () => {
        const winner = { opId: 'only', seq: 1 };

        expect(supersededByWinner([winner], winner, [])).toEqual([]);
    });

    it('lists retired rows and their own lists by seq among the group (defect #119)', () => {
        const winner = { opId: 'add', seq: 5 };
        const dead = { opId: 'dead-remove', seq: 3, supersededOpIds: 'dead-earlier' };
        const pending = { opId: 'update', seq: 4 };

        expect(supersededByWinner([winner, pending], winner, [dead])).toEqual(['update', 'dead-remove', 'dead-earlier']);
    });

    it('lists a retired row once when it also appears in the group', () => {
        const winner = { opId: 'add', seq: 5 };
        const shared = { opId: 'shared', seq: 2 };

        expect(supersededByWinner([winner, shared], winner, [shared])).toEqual(['shared']);
    });

    it('never lists the winner as retired', () => {
        const winner = { opId: 'add', seq: 5 };

        expect(supersededByWinner([winner], winner, [{ opId: 'add', seq: 1 }])).toEqual([]);
    });

    it(`keeps the newest ${SUPERSEDED_OP_ID_LIMIT} across the group and retired rows`, () => {
        const winner = { opId: 'winner', seq: SUPERSEDED_OP_ID_LIMIT + 10 };
        const retired = Array.from({ length: SUPERSEDED_OP_ID_LIMIT + 1 }, (_, index) => ({ opId: `dead-${index}`, seq: index }));
        const newestFirst = [...retired].reverse().map(row => row.opId);

        expect(supersededByWinner([winner], winner, retired)).toEqual(newestFirst.slice(0, SUPERSEDED_OP_ID_LIMIT));
    });
});

describe('supersededMeta', () => {
    it('adds nothing for an empty list', () => {
        expect(supersededMeta([])).toEqual({});
    });

    it('lists each opId once', () => {
        expect(supersededMeta(['a', 'b', 'a'])).toEqual({ supersededOpIds: ['a', 'b'] });
    });
});
