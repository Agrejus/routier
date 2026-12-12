import { describe, expect, it } from '@jest/globals';
import fc from 'fast-check';
import {
    addOpArbitrary,
    applyFieldChange,
    assignFieldChange,
    changedFields,
    describeChange,
    MODEL_CATEGORIES,
    MODEL_ID_COUNT,
    pickCandidate,
    removeOpArbitrary,
    required,
    runsAtLeast,
    seedRowsArbitrary,
    sortedRows,
    updateOpArbitrary,
} from './changeOps';
import type { ModelRow } from './changeOps';

const row: ModelRow = { _id: 'row-1', name: 'n', category: 'tools', price: 3 };

describe('changeOps', () => {
    describe('arbitraries', () => {
        it('adds rows with an id from the shared pool and a known category', () => {
            fc.assert(fc.property(addOpArbitrary, op => {
                expect(op.kind).toBe('add');
                expect(Number(op.row._id.replace('row-', ''))).toBeLessThan(MODEL_ID_COUNT);
                expect(MODEL_CATEGORIES).toContain(op.row.category);
            }));
        });

        it('seeds rows with distinct ids', () => {
            fc.assert(fc.property(seedRowsArbitrary, rows => {
                expect(new Set(rows.map(seeded => seeded._id)).size).toBe(rows.length);
            }));
        });

        it('updates and removes by a non-negative pick', () => {
            fc.assert(fc.property(updateOpArbitrary, removeOpArbitrary, (update, remove) => {
                expect(update.pick).toBeGreaterThanOrEqual(0);
                expect(remove.pick).toBeGreaterThanOrEqual(0);
                expect(['name', 'category', 'price']).toContain(update.change.field);
            }));
        });
    });

    describe('required', () => {
        it('returns a present value', () => {
            expect(required(0, 'zero')).toBe(0);
        });

        it('throws for a missing value, naming it', () => {
            expect(() => required(undefined, 'the thing')).toThrow('Missing the thing');
        });
    });

    describe('pickCandidate', () => {
        it.each([[0, 'a'], [1, 'b'], [2, 'c'], [3, 'a'], [7, 'b']])('maps pick %i onto the candidates', (pick, expected) => {
            expect(pickCandidate(['a', 'b', 'c'], pick)).toBe(expected);
        });

        it('throws when there is nothing to pick', () => {
            expect(() => pickCandidate([], 4)).toThrow('Missing a candidate among 0');
        });
    });

    describe('applyFieldChange', () => {
        it.each([
            [{ field: 'name', value: 'x' } as const, { ...row, name: 'x' }],
            [{ field: 'category', value: 'toys' } as const, { ...row, category: 'toys' }],
            [{ field: 'price', value: -1 } as const, { ...row, price: -1 }],
        ])('changes only %j', (change, expected) => {
            expect(applyFieldChange(row, change)).toEqual(expected);
        });

        it('leaves the original row untouched', () => {
            applyFieldChange(row, { field: 'name', value: 'x' });

            expect(row.name).toBe('n');
        });
    });

    describe('assignFieldChange', () => {
        it('writes the field onto the entity in place', () => {
            const entity = { ...row };

            assignFieldChange(entity, { field: 'price', value: 9 });

            expect(entity).toEqual({ ...row, price: 9 });
        });
    });

    describe('changedFields', () => {
        it('is empty for equal rows', () => {
            expect(changedFields(row, { ...row })).toEqual([]);
        });

        it('lists every differing field in declaration order', () => {
            expect(changedFields(row, { ...row, price: 4, name: 'm' })).toEqual(['name', 'price']);
        });
    });

    describe('sortedRows', () => {
        it('orders rows by id without changing the input', () => {
            const rows = [{ ...row, _id: 'b' }, { ...row, _id: 'a' }, { ...row, _id: 'b' }];

            expect(sortedRows(rows).map(sorted => sorted._id)).toEqual(['a', 'b', 'b']);
            expect(rows.map(unsorted => unsorted._id)).toEqual(['b', 'a', 'b']);
        });
    });

    describe('describeChange', () => {
        it('shows the field and its JSON value', () => {
            expect(describeChange({ field: 'name', value: 'x' })).toBe('name="x"');
        });
    });

    describe('runsAtLeast', () => {
        it.each([
            [10, 100, 100],
            [250, 100, 250],
            [250, 10_000, 10_000],
        ])('raises a floor of %i to the global %i runs as %i', (floor, global, expected) => {
            const previous = fc.readConfigureGlobal();
            fc.configureGlobal({ ...previous, numRuns: global });
            try {
                expect(runsAtLeast(floor)).toBe(expected);
            } finally {
                fc.configureGlobal(previous);
            }
        });
    });
});
