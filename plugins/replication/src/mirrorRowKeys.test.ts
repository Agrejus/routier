import { describe, expect, it } from '@jest/globals';
import { BulkPersistChanges, BulkPersistResult, SchemaCollection, type SchemaPersistChanges } from '@routier/core/collections';
import { s, type InferRoot } from '@routier/core/schema';
import { mirrorRowKeys } from './mirrorRowKeys';

const notes = s.define('rowKeysNotes', {
    id: s.string().key(),
    title: s.string(),
}).compile();

const tasks = s.define('rowKeysTasks', {
    id: s.number().key().identity(),
    title: s.string(),
}).compile();

const labels = s.define('rowKeysLabels', {
    id: s.string().key(),
    name: s.string(),
}).compile();

const pairs = s.define('rowKeysPairs', {
    left: s.string().key(),
    right: s.string().key(),
}).compile();

type NoteChanges = SchemaPersistChanges<InferRoot<typeof notes>>;

const schemas = new SchemaCollection().set(notes.id, notes).set(tasks.id, tasks).set(labels.id, labels).set(pairs.id, pairs);

const noteChanges = (fill: (changes: NoteChanges) => void): BulkPersistChanges => {
    const changes = new BulkPersistChanges();
    fill(changes.resolve<InferRoot<typeof notes>>(notes.id));
    return changes;
};

const noteKey = (id: string) => JSON.stringify([notes.id, id]);

describe('mirrorRowKeys', () => {
    it('returns no keys for an empty write', () => {
        expect(mirrorRowKeys(new BulkPersistChanges(), new BulkPersistResult(), schemas)).toEqual([]);
    });

    it('returns no keys for a schema with no changed rows', () => {
        expect(mirrorRowKeys(noteChanges(() => undefined), new BulkPersistResult(), schemas)).toEqual([]);
    });

    it.each([
        ['an add', (changes: NoteChanges) => changes.adds.push({ id: 'a', title: 'A' })],
        ['an update', (changes: NoteChanges) => changes.updates.push({ entity: { id: 'a', title: 'A' }, changeType: 'markedDirty', delta: {} })],
        ['a remove', (changes: NoteChanges) => changes.removes.push({ id: 'a', title: 'A' })],
    ])('keys the row of %s by its schema and id', (_name, fill) => {
        expect(mirrorRowKeys(noteChanges(fill), new BulkPersistResult(), schemas)).toEqual([noteKey('a')]);
    });

    it.each(['adds', 'updates', 'removes'] as const)('keys a row the source returned in its %s', (list) => {
        const result = new BulkPersistResult();
        result.resolve<InferRoot<typeof notes>>(notes.id)[list].push({ id: 'b', title: 'B' });

        expect(mirrorRowKeys(new BulkPersistChanges(), result, schemas)).toEqual([noteKey('b')]);
    });

    it('keys an add by the identity the source assigned when the request had none', () => {
        const changes = new BulkPersistChanges();
        changes.resolve<InferRoot<typeof tasks>>(tasks.id).adds.push({ title: 'T' });
        const result = new BulkPersistResult();
        result.resolve<InferRoot<typeof tasks>>(tasks.id).adds.push({ id: 7, title: 'T' });

        expect(mirrorRowKeys(changes, result, schemas)).toEqual([JSON.stringify([tasks.id, 7])]);
    });

    it('skips an add that has no id yet', () => {
        const changes = new BulkPersistChanges();
        changes.resolve<InferRoot<typeof tasks>>(tasks.id).adds.push({ title: 'T' });

        expect(mirrorRowKeys(changes, new BulkPersistResult(), schemas)).toEqual([]);
    });

    it('lists a row once when the request and the result both carry it', () => {
        const changes = noteChanges(target => target.updates.push({ entity: { id: 'a', title: 'A' }, changeType: 'markedDirty', delta: {} }));
        const result = new BulkPersistResult();
        result.resolve<InferRoot<typeof notes>>(notes.id).updates.push({ id: 'a', title: 'A' });

        expect(mirrorRowKeys(changes, result, schemas)).toEqual([noteKey('a')]);
    });

    it('keeps the same id in two schemas apart', () => {
        const changes = noteChanges(target => target.adds.push({ id: 'a', title: 'A' }));
        changes.resolve<InferRoot<typeof labels>>(labels.id).adds.push({ id: 'a', name: 'L' });

        expect(mirrorRowKeys(changes, new BulkPersistResult(), schemas)).toEqual([noteKey('a'), JSON.stringify([labels.id, 'a'])]);
    });

    it('keys a row with a compound key by every key value', () => {
        const changes = new BulkPersistChanges();
        changes.resolve<InferRoot<typeof pairs>>(pairs.id).adds.push({ left: 'x', right: 'y' }, { left: 'x', right: 'z' });

        expect(mirrorRowKeys(changes, new BulkPersistResult(), schemas)).toEqual([
            JSON.stringify([pairs.id, 'x', 'y']),
            JSON.stringify([pairs.id, 'x', 'z']),
        ]);
    });

    it('skips rows of a schema the event does not carry', () => {
        expect(mirrorRowKeys(noteChanges(target => target.adds.push({ id: 'a', title: 'A' })), new BulkPersistResult(), new SchemaCollection())).toEqual([]);
    });
});
