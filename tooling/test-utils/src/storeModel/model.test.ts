import { describe, expect, it } from '@jest/globals';
import type { ModelRow } from '../arbitraries/changeOps';
import { describeFilter, matchesFilter } from './filters';
import { canAdd, commitPending, countPending, expectedQuery, localRow, pickRow, removableIds, StoreModel, updatableIds } from './model';

const row = (id: string, category: string, price: number): ModelRow => ({ _id: id, name: id, category, price });

const modelWithPending = () => {
    const model = new StoreModel([row('a', 'tools', 1), row('b', 'toys', 5), row('c', 'tools', 9)]);
    model.pending.set('a', { kind: 'update', row: row('a', 'toys', 1) });
    model.pending.set('b', { kind: 'remove', row: row('b', 'toys', 5) });
    model.pending.set('d', { kind: 'add', row: row('d', 'tools', 2) });
    return model;
};

describe('store model', () => {
    it('starts with the seed committed and nothing pending', () => {
        const model = new StoreModel([row('a', 'tools', 1)]);

        expect([...model.committed.keys()]).toEqual(['a']);
        expect(model.pending.size).toBe(0);
    });

    it('reads the pending value of a row before its committed one', () => {
        const model = modelWithPending();

        expect(localRow(model, 'a')).toEqual(row('a', 'toys', 1));
        expect(localRow(model, 'c')).toEqual(row('c', 'tools', 9));
        expect(localRow(model, 'z')).toBeUndefined();
    });

    it('updates committed and added rows that are not being removed', () => {
        expect(updatableIds(modelWithPending())).toEqual(['a', 'c', 'd']);
    });

    it('removes only committed rows that are not already being removed', () => {
        expect(removableIds(modelWithPending())).toEqual(['a', 'c']);
    });

    it.each([['a', false], ['b', false], ['d', false], ['e', true]])('can add %s: %s', (id, expected) => {
        expect(canAdd(modelWithPending(), id)).toBe(expected);
    });

    it('counts pending changes by kind', () => {
        const model = modelWithPending();

        expect([countPending(model, 'add'), countPending(model, 'update'), countPending(model, 'remove')]).toEqual([1, 1, 1]);
    });

    it('picks the local value of a candidate', () => {
        expect(pickRow(modelWithPending(), ['a', 'c'], 2)).toEqual(row('a', 'toys', 1));
    });

    it('refuses to pick a row the model does not hold', () => {
        expect(() => pickRow(modelWithPending(), ['z'], 0)).toThrow('Missing row z');
    });

    it('queries committed values but answers with local ones', () => {
        expect(expectedQuery(modelWithPending(), { kind: 'category', category: 'tools' })).toEqual([row('a', 'toys', 1), row('c', 'tools', 9)]);
    });

    it('commits adds and updates, and drops removes', () => {
        const model = modelWithPending();

        commitPending(model);

        expect([...model.committed.values()].sort((left, right) => left._id.localeCompare(right._id)))
            .toEqual([row('a', 'toys', 1), row('c', 'tools', 9), row('d', 'tools', 2)]);
        expect(model.pending.size).toBe(0);
    });
});

describe('row filters', () => {
    it.each([
        [{ kind: 'category', category: 'tools' } as const, row('x', 'tools', 0), true],
        [{ kind: 'category', category: 'tools' } as const, row('x', 'toys', 0), false],
        [{ kind: 'priceAbove', price: 3 } as const, row('x', 'toys', 3), false],
        [{ kind: 'priceAbove', price: 3 } as const, row('x', 'toys', 4), true],
        [{ kind: 'categoryAndPriceAtMost', category: 'toys', price: 3 } as const, row('x', 'toys', 3), true],
        [{ kind: 'categoryAndPriceAtMost', category: 'toys', price: 3 } as const, row('x', 'toys', 4), false],
        [{ kind: 'categoryAndPriceAtMost', category: 'toys', price: 3 } as const, row('x', 'tools', 1), false],
    ])('%j matches %j: %s', (filter, candidate, expected) => {
        expect(matchesFilter(candidate, filter)).toBe(expected);
    });

    it('describes a filter as JSON', () => {
        expect(describeFilter({ kind: 'priceAbove', price: 1 })).toBe('{"kind":"priceAbove","price":1}');
    });
});
