import { afterEach, describe, expect, it } from '@jest/globals';
import type { DbPluginQueryEvent, ITranslatedValue } from '@routier/core/plugins';
import type { PluginEventCallbackResult } from '@routier/core/results';
import { s } from '@routier/core/schema';
import { uuid } from '@routier/core/utilities';
import { MemoryPlugin } from '@routier/memory-plugin';
import { DataStore } from '../DataStore';

const rowSchema = s.define('disposedSubscriptionRows', { id: s.string().key(), name: s.string(), score: s.number() }).compile();

class RowStore extends DataStore {
    rows = this.collection(rowSchema).proxy().create();
}

class HeldReads extends MemoryPlugin {
    holding = false;
    held: (() => void)[] = [];

    override query<TRoot extends {}, TShape = TRoot>(event: DbPluginQueryEvent<TRoot, TShape>, done: PluginEventCallbackResult<ITranslatedValue<TShape>>): void {
        super.query(event, result => {
            if (this.holding) {
                this.held.push(() => done(result));
                return;
            }
            done(result);
        });
    }

    release() {
        for (const release of this.held.splice(0)) {
            release();
        }
    }
}

const stores: RowStore[] = [];

afterEach(() => {
    for (const store of stores.splice(0)) {
        store[Symbol.dispose]();
    }
});

const until = async (check: () => boolean) => {
    const giveUpAt = Date.now() + 2000;
    while (!check() && Date.now() < giveUpAt) {
        await new Promise(resolve => setTimeout(resolve, 5));
    }
};

type Live = ReturnType<RowStore['rows']['subscribe']>;
type Terminal = (live: Live, onResult: () => void) => () => void;

const terminals: [string, Terminal][] = [
    ['toArray', (live, onResult) => live.toArray(onResult)],
    ['first', (live, onResult) => live.first(onResult)],
    ['first with a filter', (live, onResult) => live.first(r => r.name === 'first', onResult)],
    ['first with params', (live, onResult) => live.first(([r, p]) => r.name === p.name, { name: 'first' }, onResult)],
    ['firstOrUndefined', (live, onResult) => live.firstOrUndefined(onResult)],
    ['firstOrUndefined with a filter', (live, onResult) => live.firstOrUndefined(r => r.name === 'first', onResult)],
    ['some', (live, onResult) => live.some(onResult)],
    ['some with a filter', (live, onResult) => live.some(r => r.name === 'first', onResult)],
    ['every', (live, onResult) => live.every(r => r.score >= 0, onResult)],
    ['every with params', (live, onResult) => live.every(([r, p]) => r.score >= p.least, { least: 0 }, onResult)],
    ['count', (live, onResult) => live.count(onResult)],
    ['distinct', (live, onResult) => live.map(r => r.name).distinct(onResult)],
    ['toGroup', (live, onResult) => live.toGroup(r => r.name, onResult)],
    ['min', (live, onResult) => live.min(r => r.score, onResult)],
    ['max', (live, onResult) => live.max(r => r.score, onResult)],
    ['sum', (live, onResult) => live.sum(r => r.score, onResult)],
];

const open = (holdFirstRead: boolean) => {
    const name = `disposed-subscription-${uuid(8)}`;
    const plugin = new HeldReads(name);
    plugin.holding = holdFirstRead;
    const subscriber = new RowStore(plugin);
    const writer = new RowStore(new MemoryPlugin(name));
    stores.push(subscriber, writer);
    return { plugin, subscriber, writer };
};

const subscribed = (holdFirstRead: boolean, terminal: Terminal = terminals[0][1]) => {
    const { plugin, subscriber, writer } = open(holdFirstRead);
    const calls: number[] = [];
    const unsubscribe = terminal(subscriber.rows.subscribe(), () => calls.push(calls.length));
    return { plugin, subscriber, writer, calls, unsubscribe };
};

describe('a live query unsubscribed while its query is in flight', () => {
    it('does not call back with a re-query that lands after unsubscribe', async () => {
        const { plugin, writer, calls, unsubscribe } = subscribed(false);
        await until(() => calls.length === 1);
        plugin.holding = true;
        await writer.rows.addAsync({ id: 'a', name: 'first', score: 1 });
        await writer.saveChangesAsync();
        await until(() => plugin.held.length === 1);

        unsubscribe();
        plugin.release();

        expect(calls).toHaveLength(1);
    });

    it.each(terminals)('%s does not call back with a first result that lands after unsubscribe', (_name, terminal) => {
        const { plugin, calls, unsubscribe } = subscribed(true, terminal);

        unsubscribe();
        plugin.release();

        expect(calls).toHaveLength(0);
    });

    it.each(terminals)('%s calls back with a held first result while still subscribed', (_name, terminal) => {
        const { plugin, calls, unsubscribe } = subscribed(true, terminal);

        plugin.release();
        unsubscribe();

        expect(calls).toHaveLength(1);
    });

    it.each(terminals)('%s calls back with a first result that is not held', async (_name, terminal) => {
        const { calls, unsubscribe } = subscribed(false, terminal);
        await until(() => calls.length === 1);

        unsubscribe();

        expect(calls).toHaveLength(1);
    });

    it('keeps calling back with re-queries after the first result while subscribed', async () => {
        const { writer, calls, unsubscribe } = subscribed(false);
        await until(() => calls.length === 1);

        await writer.rows.addAsync({ id: 'a', name: 'first', score: 1 });
        await writer.saveChangesAsync();
        await until(() => calls.length === 2);
        unsubscribe();

        expect(calls).toHaveLength(2);
    });

    it('is safe to unsubscribe twice before the first result lands', () => {
        const { plugin, calls, unsubscribe } = subscribed(true);

        unsubscribe();
        unsubscribe();
        plugin.release();

        expect(calls).toHaveLength(0);
    });

    it('stops only the unsubscribed terminal when one live query runs two', () => {
        const { plugin, subscriber } = open(true);
        const live = subscriber.rows.subscribe();
        const stopped: number[] = [];
        const kept: number[] = [];
        const unsubscribeStopped = live.toArray(() => stopped.push(stopped.length));
        const unsubscribeKept = live.count(() => kept.push(kept.length));

        unsubscribeStopped();
        plugin.release();
        unsubscribeKept();

        expect({ stopped: stopped.length, kept: kept.length }).toEqual({ stopped: 0, kept: 1 });
    });

    it('still calls back for a query that is not subscribed', () => {
        const { plugin, subscriber } = open(true);
        const calls: number[] = [];

        subscriber.rows.toArray(() => calls.push(calls.length));
        plugin.release();

        expect(calls).toHaveLength(1);
    });
});
