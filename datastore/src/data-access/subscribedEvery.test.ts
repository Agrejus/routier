import { afterEach, describe, expect, it } from '@jest/globals';
import { dataOf, disposeStores, openFailing, openPair, recorder, until, type Row } from './liveTerminals.test.helpers';

afterEach(disposeStores);

const positive = [{ id: 'a', name: 'first', score: 1 }, { id: 'b', name: 'second', score: 2 }];

describe('a subscribed every', () => {
    it('returns an unsubscribe function', async () => {
        const { subscriber } = await openPair(positive);
        const { results, record } = recorder<boolean>();

        const unsubscribe = subscriber.rows.subscribe().every(r => r.score > 0, record);
        await until(() => results.length === 1);
        unsubscribe();

        expect(typeof unsubscribe).toBe('function');
    });

    it('calls back with true when every row matches', async () => {
        const { subscriber } = await openPair(positive);
        const { results, record } = recorder<boolean>();

        const unsubscribe = subscriber.rows.subscribe().every(r => r.score > 0, record);
        await until(() => results.length === 1);
        unsubscribe();

        expect(dataOf(results)).toEqual([true]);
    });

    it('calls back with false when one row does not match', async () => {
        const { subscriber } = await openPair([...positive, { id: 'c', name: 'third', score: -1 }]);
        const { results, record } = recorder<boolean>();

        const unsubscribe = subscriber.rows.subscribe().every(r => r.score > 0, record);
        await until(() => results.length === 1);
        unsubscribe();

        expect(dataOf(results)).toEqual([false]);
    });

    it('calls back with true for an empty collection', async () => {
        const { subscriber } = await openPair([]);
        const { results, record } = recorder<boolean>();

        const unsubscribe = subscriber.rows.subscribe().every(r => r.score > 0, record);
        await until(() => results.length === 1);
        unsubscribe();

        expect(dataOf(results)).toEqual([true]);
    });

    it('re-runs when a saved change breaks the condition', async () => {
        const { subscriber, writer } = await openPair(positive);
        const { results, record } = recorder<boolean>();

        const unsubscribe = subscriber.rows.subscribe().every(r => r.score > 0, record);
        await until(() => results.length === 1);
        await writer.rows.addAsync({ id: 'c', name: 'third', score: -1 });
        await writer.saveChangesAsync();
        await until(() => results.length === 2);
        unsubscribe();

        expect(dataOf(results)).toEqual([true, false]);
    });

    it('re-runs with params and shapes the re-run through them', async () => {
        const { subscriber, writer } = await openPair(positive);
        const { results, record } = recorder<boolean>();

        const unsubscribe = subscriber.rows.subscribe().every(([r, p]) => r.score >= p.least, { least: 1 }, record);
        await until(() => results.length === 1);
        await writer.rows.addAsync({ id: 'c', name: 'third', score: 0 });
        await writer.saveChangesAsync();
        await until(() => results.length === 2);
        unsubscribe();

        expect(dataOf(results)).toEqual([true, false]);
    });

    it('stops re-running after unsubscribe', async () => {
        const { subscriber, writer } = await openPair(positive);
        const { results, record } = recorder<boolean>();
        const watched = recorder<Row[]>();

        const unsubscribe = subscriber.rows.subscribe().every(r => r.score > 0, record);
        await until(() => results.length === 1);
        unsubscribe();
        const stopWatching = subscriber.rows.subscribe().toArray(watched.record);
        await until(() => watched.results.length === 1);
        await writer.rows.addAsync({ id: 'c', name: 'third', score: -1 });
        await writer.saveChangesAsync();
        await until(() => watched.results.length === 2);
        stopWatching();

        expect(dataOf(results)).toEqual([true]);
    });

    it('is safe to unsubscribe twice', async () => {
        const { subscriber } = await openPair(positive);
        const { results, record } = recorder<boolean>();

        const unsubscribe = subscriber.rows.subscribe().every(r => r.score > 0, record);
        await until(() => results.length === 1);

        expect(() => {
            unsubscribe();
            unsubscribe();
        }).not.toThrow();
    });

    it('calls back with the error when the read fails', async () => {
        const store = openFailing();
        const { results, record } = recorder<boolean>();

        const unsubscribe = store.rows.subscribe().every(r => r.score > 0, record);
        await until(() => results.length === 1);
        unsubscribe();

        expect(dataOf(results)).toEqual(['error']);
    });

    it('still runs once when not subscribed', async () => {
        const { subscriber } = await openPair(positive);
        const results: boolean[] = [];

        subscriber.rows.every(r => r.score > 0, result => {
            results.push(result.ok === 'success' && result.data);
        });
        await until(() => results.length === 1);

        expect(results).toEqual([true]);
    });
});
