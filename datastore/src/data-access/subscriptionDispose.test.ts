import { afterEach, describe, expect, it } from '@jest/globals';
import type { DbPluginQueryEvent, ITranslatedValue } from '@routier/core/plugins';
import type { PluginEventCallbackResult } from '@routier/core/results';
import { s } from '@routier/core/schema';
import { uuid } from '@routier/core/utilities';
import { MemoryPlugin } from '@routier/memory-plugin';
import { DataStore } from '../DataStore';

const rowSchema = s.define('disposedSubscriptionRows', { id: s.string().key(), name: s.string() }).compile();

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

const subscribed = (holdFirstRead: boolean) => {
    const name = `disposed-subscription-${uuid(8)}`;
    const plugin = new HeldReads(name);
    plugin.holding = holdFirstRead;
    const subscriber = new RowStore(plugin);
    const writer = new RowStore(new MemoryPlugin(name));
    stores.push(subscriber, writer);
    const calls: number[] = [];
    const unsubscribe = subscriber.rows.subscribe().toArray(() => calls.push(calls.length));
    return { plugin, writer, calls, unsubscribe };
};

describe('a live query unsubscribed while its query is in flight', () => {
    it('does not call back with a re-query that lands after unsubscribe', async () => {
        const { plugin, writer, calls, unsubscribe } = subscribed(false);
        await until(() => calls.length === 1);
        plugin.holding = true;
        await writer.rows.addAsync({ id: 'a', name: 'first' });
        await writer.saveChangesAsync();
        await until(() => plugin.held.length === 1);

        unsubscribe();
        plugin.release();

        expect(calls).toHaveLength(1);
    });

    it.failing('does not call back with a first result that lands after unsubscribe (known defect #78)', () => {
        const { plugin, calls, unsubscribe } = subscribed(true);

        unsubscribe();
        plugin.release();

        expect(calls).toHaveLength(0);
    });
});
