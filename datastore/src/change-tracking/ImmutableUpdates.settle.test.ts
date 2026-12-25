import { describe, expect, it } from '@jest/globals';
import { s, type CompiledSchema, type InferType } from '@routier/core/schema';
import { changesSince, ImmutableUpdates, type PendingUpdate } from './ImmutableUpdates';

const rows = s.define('immutableSettleRows', {
    id: s.string().key(),
    name: s.string(),
    nickname: s.string(),
    address: s.object({ city: s.string(), zip: s.string() }),
    tags: s.array(s.string()),
}).compile();

type RowRoot = typeof rows extends CompiledSchema<infer T> ? T : never;
type Row = InferType<RowRoot>;

const stored = (overrides: Partial<Row> = {}): Row => ({ id: 'a', name: 'v0', nickname: 'nick', address: { city: 'Paris', zip: '75001' }, tags: ['x'], ...overrides });

const pendingOf = (updates: ImmutableUpdates<RowRoot>) => [...updates.entries()][0]?.[1];

const opened = (attached: Row = stored()) => {
    const updates = new ImmutableUpdates(rows);
    let canonical: Row | undefined = attached;
    const resolve = () => canonical;

    return {
        updates,
        resolve,
        attach: (row: Row | undefined) => { canonical = row; },
        sentAs: (patch: Partial<Row>): PendingUpdate<RowRoot> => {
            updates.update(attached, patch, resolve);
            const pending = pendingOf(updates);

            if (pending === undefined) {
                throw new Error('nothing pending');
            }

            return pending;
        },
    };
};

describe('ImmutableUpdates.settle', () => {
    it('drops the update the save sent when nothing changed since', () => {
        const { updates, resolve, sentAs } = opened();
        const sent = sentAs({ name: 'v1' });

        updates.settle('a', sent, resolve);

        expect(updates.has('a')).toBe(false);
    });

    it('leaves nothing pending when the update was dropped meanwhile', () => {
        const { updates, resolve, sentAs } = opened();
        const sent = sentAs({ name: 'v1' });
        updates.forget('a');

        updates.settle('a', sent, resolve);

        expect(updates.has('a')).toBe(false);
    });

    it('keeps a change made since, against the stored row', () => {
        const { updates, resolve, attach, sentAs } = opened();
        const sent = sentAs({ name: 'v1' });
        updates.update(stored(), { name: 'v2' }, resolve);
        attach(stored({ name: 'v1' }));

        updates.settle('a', sent, resolve);

        const pending = pendingOf(updates);
        expect(pending?.original).toEqual(stored({ name: 'v1' }));
        expect(pending?.current).toEqual(stored({ name: 'v2' }));
        expect(pending?.patch).toEqual({ name: 'v2' });
    });

    it('keeps only the property changed since', () => {
        const { updates, resolve, attach, sentAs } = opened();
        const sent = sentAs({ name: 'v1' });
        updates.update(stored(), { nickname: 'later' }, resolve);
        attach(stored({ name: 'v1' }));

        updates.settle('a', sent, resolve);

        expect(updates.current('a')).toEqual(stored({ name: 'v1', nickname: 'later' }));
        expect(pendingOf(updates)?.patch).toEqual({ nickname: 'later' });
    });

    it('keeps the stored value of a property the change since did not touch', () => {
        const { updates, resolve, attach, sentAs } = opened();
        const sent = sentAs({ name: 'v1' });
        updates.update(stored(), { name: 'v2' }, resolve);
        attach(stored({ name: 'v1', nickname: 'rewritten' }));

        updates.settle('a', sent, resolve);

        expect(updates.current('a')).toEqual(stored({ name: 'v2', nickname: 'rewritten' }));
    });

    it('keeps a nested change since, merged into the stored object', () => {
        const { updates, resolve, attach, sentAs } = opened();
        const sent = sentAs({ name: 'v1' });
        updates.update(stored(), { address: { zip: '69001' } }, resolve);
        attach(stored({ name: 'v1', address: { city: 'Lyon', zip: '75001' } }));

        updates.settle('a', sent, resolve);

        expect(updates.current('a')?.address).toEqual({ city: 'Lyon', zip: '69001' });
    });

    it('drops an update set back to what the save sent', () => {
        const { updates, resolve, sentAs } = opened();
        const sent = sentAs({ name: 'v1' });
        updates.update(stored(), { name: 'v2' }, resolve);
        updates.update(stored(), { name: 'v1' }, resolve);

        updates.settle('a', sent, resolve);

        expect(updates.has('a')).toBe(false);
    });

    it('drops a change since when the row is no longer attached', () => {
        const { updates, resolve, attach, sentAs } = opened();
        const sent = sentAs({ name: 'v1' });
        updates.update(stored(), { name: 'v2' }, resolve);
        attach(undefined);

        updates.settle('a', sent, resolve);

        expect(updates.has('a')).toBe(false);
    });

    it('drops an update whose only difference since is a copied array', () => {
        const { updates, resolve, attach, sentAs } = opened();
        const first = sentAs({ name: 'v1' });
        updates.update(stored(), { name: 'v2' }, resolve);
        const second = pendingOf(updates);
        attach(stored({ name: 'v1' }));
        updates.settle('a', first, resolve);
        attach(stored({ name: 'v2' }));

        if (second === undefined) {
            throw new Error('nothing pending');
        }

        updates.settle('a', second, resolve);

        expect(updates.has('a')).toBe(false);
    });

    it('does not share the stored row with the pending one', () => {
        const { updates, resolve, attach, sentAs } = opened();
        const sent = sentAs({ name: 'v1' });
        updates.update(stored(), { name: 'v2' }, resolve);
        const row = stored({ name: 'v1' });
        attach(row);

        updates.settle('a', sent, resolve);

        expect(updates.current('a')).not.toBe(row);
        expect(row.name).toBe('v1');
    });
});

describe('changesSince', () => {
    it('is empty for the same value', () => {
        const row = { name: 'a', tags: ['x'] };

        expect(changesSince(row, row)).toEqual({});
    });

    it('holds a changed property', () => {
        expect(changesSince({ name: 'a', price: 1 }, { name: 'b', price: 1 })).toEqual({ name: 'b' });
    });

    it('leaves out a copied array that holds the same items', () => {
        expect(changesSince({ tags: ['x'] }, { tags: ['x'] })).toEqual({});
    });

    it('holds an array whose items changed', () => {
        expect(changesSince({ tags: ['x'] }, { tags: ['y'] })).toEqual({ tags: ['y'] });
    });

    it('holds the changed part of a nested object', () => {
        expect(changesSince({ address: { city: 'a', zip: '1' } }, { address: { city: 'b', zip: '1' } })).toEqual({ address: { city: 'b' } });
    });
});
