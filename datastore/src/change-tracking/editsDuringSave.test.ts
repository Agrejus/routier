import { describe, expect, it } from '@jest/globals';
import { keepPendingEdits, pendingPaths, rootOf, sameValue, sentPathsOf, valueAtKey, valueAtPath, withCurrentRoots } from './editsDuringSave';

type Row = { name: string; address: { city: string }; tags: string[]; note: string | null };

const entity = (): Row => ({ name: 'v1', address: { city: 'Paris' }, tags: ['x', 'y'], note: null });

const tracking = () => ({ changes: {}, original: {}, isDirty: true, isPaused: false });

describe('rootOf', () => {
    it.each([
        ['name', 'name'],
        ['address.city', 'address'],
        ['tags.2', 'tags'],
        ['', ''],
    ])('takes the root of %j as %j', (path, root) => {
        expect(rootOf(path)).toBe(root);
    });
});

describe('valueAtPath', () => {
    it.each([
        ['name', 'v1'],
        ['address.city', 'Paris'],
        ['tags.1', 'y'],
        ['tags.length', 2],
        ['note', null],
        ['missing', undefined],
        ['missing.deeper', undefined],
        ['note.deeper', undefined],
        ['name.length', undefined],
    ])('reads %j', (path, value) => {
        expect(valueAtPath(entity(), path)).toBe(value);
    });

    it('returns the nested object itself', () => {
        const row = entity();

        expect(valueAtPath(row, 'address')).toBe(row.address);
    });
});

describe('valueAtKey', () => {
    it('reads an own key', () => {
        expect(valueAtKey(entity(), 'name')).toBe('v1');
    });

    it('reads a key holding a dot as one key', () => {
        expect(valueAtKey({ 'address.city': 'Lyon', address: { city: 'Paris' } }, 'address.city')).toBe('Lyon');
    });

    it('returns undefined for a missing key', () => {
        expect(valueAtKey(entity(), 'missing')).toBeUndefined();
    });
});

describe('sentPathsOf', () => {
    it('records nothing when nothing changed', () => {
        expect(sentPathsOf(entity(), {}).size).toBe(0);
    });

    it('records the value each changed path holds now', () => {
        expect([...sentPathsOf(entity(), { name: 'stale', 'address.city': 'stale' })]).toEqual([['name', 'v1'], ['address.city', 'Paris']]);
    });
});

describe('pendingPaths', () => {
    it('finds nothing when every sent path still holds what was sent', () => {
        const row = entity();

        expect(pendingPaths(row, sentPathsOf(row, { name: 'v1' }), { name: 'v1' })).toEqual([]);
    });

    it('finds nothing when nothing was sent or changed', () => {
        expect(pendingPaths(entity(), new Map(), {})).toEqual([]);
    });

    it('finds a sent path that changed since', () => {
        const row = entity();
        const sent = sentPathsOf(row, { name: 'v1' });
        row.name = 'v2';

        expect(pendingPaths(row, sent, { name: 'v2' })).toEqual(['name']);
    });

    it('finds a sent path set back to its value from before the save', () => {
        const row = entity();
        const sent = sentPathsOf(row, { name: 'v1' });
        row.name = 'v0';

        expect(pendingPaths(row, sent, {})).toEqual(['name']);
    });

    it('finds a path changed only after the save was sent', () => {
        const row = entity();

        expect(pendingPaths(row, new Map(), { 'address.city': 'Paris' })).toEqual(['address.city']);
    });

    it('lists a path both sent and changed once', () => {
        const row = entity();
        const sent = sentPathsOf(row, { name: 'v1' });
        row.name = 'v2';

        expect(pendingPaths(row, sent, { name: 'v2' })).toEqual(['name']);
    });

    it('treats NaN as unchanged', () => {
        const row = { score: Number.NaN };

        expect(pendingPaths(row, sentPathsOf(row, { score: Number.NaN }), { score: Number.NaN })).toEqual([]);
    });

    it('treats a replaced object as changed', () => {
        const row = entity();
        const sent = sentPathsOf(row, { address: row.address });
        row.address = { city: 'Paris' };

        expect(pendingPaths(row, sent, { address: row.address })).toEqual(['address']);
    });
});

describe('withCurrentRoots', () => {
    const declared = (root: string) => root !== 'undeclared';

    it('replaces each pending root with its current value', () => {
        const current = { name: 'v2', address: { city: 'Lyon' }, tags: ['z'] };

        expect(withCurrentRoots({ id: 'a', name: 'v1', address: { city: 'Paris' }, tags: ['x'] }, current, ['address.city', 'tags.0'], declared))
            .toEqual({ id: 'a', name: 'v1', address: { city: 'Lyon' }, tags: ['z'] });
    });

    it('leaves the update untouched', () => {
        const update = { name: 'v1' };

        withCurrentRoots(update, { name: 'v2' }, ['name'], declared);

        expect(update).toEqual({ name: 'v1' });
    });

    it('returns a copy when nothing is pending', () => {
        const update = { name: 'v1' };
        const patched = withCurrentRoots(update, { name: 'v2' }, [], declared);

        expect(patched).toEqual(update);
        expect(patched).not.toBe(update);
    });

    it('skips a root the schema does not declare', () => {
        expect(withCurrentRoots({ name: 'v1' }, { undeclared: 'x' }, ['undeclared'], declared)).toEqual({ name: 'v1' });
    });

    it('carries a deleted root as undefined', () => {
        expect(withCurrentRoots({ nickname: 'nick' }, {}, ['nickname'], declared)).toStrictEqual({ nickname: undefined });
    });
});

describe('keepPendingEdits', () => {
    it('keeps each pending path that differs from what was stored', () => {
        const state = tracking();

        keepPendingEdits(state, { name: 'v2', note: 'n' }, { name: 'v1', note: 'n' }, ['name', 'note']);

        expect(state).toEqual({ changes: { name: 'v2' }, original: { name: 'v1' }, isDirty: true, isPaused: false });
    });

    it('settles clean when every pending path matches what was stored', () => {
        const state = tracking();

        keepPendingEdits(state, { name: 'v1' }, { name: 'v1' }, ['name']);

        expect(state).toEqual({ changes: {}, original: {}, isDirty: false, isPaused: false });
    });

    it('settles clean with nothing pending', () => {
        const state = tracking();

        keepPendingEdits(state, { name: 'v2' }, { name: 'v1' }, []);

        expect(state.isDirty).toBe(false);
    });

    it('keeps a nested path and an array length', () => {
        const state = tracking();

        keepPendingEdits(state, { tags: ['x', 'y', 'z'] }, { tags: ['x', 'y'] }, ['tags.2', 'tags.length']);

        expect(state.changes).toEqual({ 'tags.2': 'z', 'tags.length': 3 });
        expect(state.original).toStrictEqual({ 'tags.2': undefined, 'tags.length': 2 });
    });

    it('keeps a deleted property against its stored value', () => {
        const state = tracking();

        keepPendingEdits(state, {}, { nickname: 'nick' }, ['nickname']);

        expect(state.changes).toStrictEqual({ nickname: undefined });
        expect(state.original).toEqual({ nickname: 'nick' });
    });

    it('leaves the pause flag alone', () => {
        const state = { ...tracking(), isPaused: true };

        keepPendingEdits(state, {}, {}, []);

        expect(state.isPaused).toBe(true);
    });
});

describe('sameValue', () => {
    it.each([
        ['equal strings', 'a', 'a'],
        ['NaN', Number.NaN, Number.NaN],
        ['null', null, null],
        ['undefined', undefined, undefined],
        ['equal arrays', ['x', 'y'], ['x', 'y']],
        ['equal objects', { city: 'Paris', zip: '75001' }, { city: 'Paris', zip: '75001' }],
        ['equal objects in another key order', { city: 'Paris', zip: '75001' }, { zip: '75001', city: 'Paris' }],
        ['nested objects', { address: { city: 'Paris' }, tags: ['x'] }, { address: { city: 'Paris' }, tags: ['x'] }],
        ['dates at one instant', new Date(5), new Date(5)],
        ['empty arrays', [], []],
    ])('treats %s as the same', (_name, left, right) => {
        expect(sameValue(left, right)).toBe(true);
    });

    it.each([
        ['different strings', 'a', 'b'],
        ['a string and a number', '1', 1],
        ['null and undefined', null, undefined],
        ['null and an object', null, {}],
        ['an object and null', {}, null],
        ['arrays of another length', ['x'], ['x', 'y']],
        ['arrays with another item', ['x', 'y'], ['x', 'z']],
        ['an array and an object with its keys', ['x'], { 0: 'x' }],
        ['an object with another value', { city: 'Paris' }, { city: 'Lyon' }],
        ['an object with another key', { city: 'Paris' }, { town: 'Paris' }],
        ['an object with an undefined key and one without', { city: undefined }, { town: undefined }],
        ['dates at other instants', new Date(5), new Date(6)],
        ['a date and an empty object', new Date(5), {}],
        ['an empty object and a date', {}, new Date(5)],
        ['zero and minus zero', 0, -0],
    ])('treats %s as different', (_name, left, right) => {
        expect(sameValue(left, right)).toBe(false);
    });
});
