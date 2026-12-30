import type { DbPluginQueryEvent, ITranslatedValue } from '@routier/core/plugins';
import { PluginEventResult, type PluginEventCallbackResult, type ResultType } from '@routier/core/results';
import { s } from '@routier/core/schema';
import { uuid } from '@routier/core/utilities';
import { MemoryPlugin } from '@routier/memory-plugin';
import { DataStore } from '../DataStore';

const rowSchema = s.define('liveTerminalRows', { id: s.string().key(), name: s.string(), score: s.number() }).compile();

export class RowStore extends DataStore {
    rows = this.collection(rowSchema).proxy().create();
}

export type Row = { id: string; name: string; score: number };

class FailingReads extends MemoryPlugin {
    override query<TRoot extends {}, TShape = TRoot>(event: DbPluginQueryEvent<TRoot, TShape>, done: PluginEventCallbackResult<ITranslatedValue<TShape>>): void {
        done(PluginEventResult.error(event.id, new Error('the database refused the read')));
    }
}

const stores: RowStore[] = [];

export const disposeStores = () => {
    for (const store of stores.splice(0)) {
        store[Symbol.dispose]();
    }
};

export const until = async (check: () => boolean) => {
    const giveUpAt = Date.now() + 2000;
    while (!check() && Date.now() < giveUpAt) {
        await new Promise(resolve => setTimeout(resolve, 5));
    }
};

export const openPair = async (seed: Row[]) => {
    const name = `live-terminals-${uuid(8)}`;
    const subscriber = new RowStore(new MemoryPlugin(name));
    const writer = new RowStore(new MemoryPlugin(name));
    stores.push(subscriber, writer);

    if (seed.length > 0) {
        await writer.rows.addAsync(...seed);
        await writer.saveChangesAsync();
    }

    return { subscriber, writer };
};

export const openFailing = () => {
    const store = new RowStore(new FailingReads(`live-terminals-failing-${uuid(8)}`));
    stores.push(store);
    return store;
};

export const recorder = <T>() => {
    const results: ResultType<T>[] = [];
    const record = (result: ResultType<T>) => {
        results.push(result);
    };
    return { results, record };
};

export const dataOf = <T>(results: ResultType<T>[]) => results.map(result => result.ok === 'success' ? result.data : result.ok);
