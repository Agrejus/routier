import { afterEach, describe, expect, it } from '@jest/globals';
import { dataOf, disposeStores, openFailing, openPair, recorder, until, type Row, type RowStore } from './liveTerminals.test.helpers';

afterEach(disposeStores);

const seed = [{ id: 'a', name: 'first', score: 1 }, { id: 'b', name: 'second', score: 2 }];

const ids = (rows: Row[]) => rows.map(row => row.id).sort();

const afterAnotherSave = async (subscriber: RowStore, writer: RowStore, row: Row) => {
    const watched = recorder<Row[]>();
    const stopWatching = subscriber.rows.subscribe().toArray(watched.record);
    await until(() => watched.results.length === 1);
    await writer.rows.addAsync(row);
    await writer.saveChangesAsync();
    await until(() => watched.results.length === 2);
    stopWatching();
};

describe('a subscribed remove', () => {
    it('removes every row once when given no filter', async () => {
        const { subscriber } = await openPair(seed);
        const { results, record } = recorder<Row[]>();

        subscriber.rows.subscribe().remove(record);
        await until(() => results.length === 1);
        await subscriber.saveChangesAsync();

        expect(await subscriber.rows.toArrayAsync()).toEqual([]);
    });

    it('calls back with the removed rows', async () => {
        const { subscriber } = await openPair(seed);
        const { results, record } = recorder<Row[]>();

        subscriber.rows.subscribe().remove(record);
        await until(() => results.length === 1);

        expect(results.map(result => result.ok === 'success' ? ids(result.data) : [])).toEqual([['a', 'b']]);
    });

    it('removes only the rows that match a filter', async () => {
        const { subscriber } = await openPair(seed);
        const { results, record } = recorder<Row[]>();

        subscriber.rows.subscribe().remove(r => r.name === 'first', record);
        await until(() => results.length === 1);
        await subscriber.saveChangesAsync();

        expect(ids(await subscriber.rows.toArrayAsync())).toEqual(['b']);
    });

    it('removes only the rows that match a filter with params', async () => {
        const { subscriber } = await openPair(seed);
        const { results, record } = recorder<Row[]>();

        subscriber.rows.subscribe().remove(([r, p]) => r.score >= p.least, { least: 2 }, record);
        await until(() => results.length === 1);
        await subscriber.saveChangesAsync();

        expect(ids(await subscriber.rows.toArrayAsync())).toEqual(['a']);
    });

    it('calls back with no rows when nothing is stored', async () => {
        const { subscriber } = await openPair([]);
        const { results, record } = recorder<Row[]>();

        subscriber.rows.subscribe().remove(record);
        await until(() => results.length === 1);

        expect(dataOf(results)).toEqual([[]]);
    });

    it('does not call back again after a later save', async () => {
        const { subscriber, writer } = await openPair(seed);
        const { results, record } = recorder<Row[]>();

        subscriber.rows.subscribe().remove(r => r.name === 'first', record);
        await until(() => results.length === 1);
        await subscriber.saveChangesAsync();
        await afterAnotherSave(subscriber, writer, { id: 'c', name: 'first', score: 3 });

        expect(results).toHaveLength(1);
    });

    it('leaves a matching row added later in place', async () => {
        const { subscriber, writer } = await openPair(seed);
        const { results, record } = recorder<Row[]>();

        subscriber.rows.subscribe().remove(r => r.name === 'first', record);
        await until(() => results.length === 1);
        await subscriber.saveChangesAsync();
        await afterAnotherSave(subscriber, writer, { id: 'c', name: 'first', score: 3 });
        await subscriber.saveChangesAsync();

        expect(ids(await subscriber.rows.toArrayAsync())).toEqual(['b', 'c']);
    });

    it('calls back once with the error when the read fails', async () => {
        const store = openFailing();
        const { results, record } = recorder<Row[]>();

        store.rows.subscribe().remove(record);
        await until(() => results.length === 1);

        expect(dataOf(results)).toEqual(['error']);
    });

    it('behaves the same when not subscribed', async () => {
        const { subscriber } = await openPair(seed);
        const { results, record } = recorder<Row[]>();

        subscriber.rows.where(r => r.name === 'second').remove(record);
        await until(() => results.length === 1);
        await subscriber.saveChangesAsync();

        expect(ids(await subscriber.rows.toArrayAsync())).toEqual(['a']);
    });
});
