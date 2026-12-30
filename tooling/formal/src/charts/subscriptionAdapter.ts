import { expect } from "@jest/globals";
import type { DbPluginQueryEvent, ITranslatedValue } from "@routier/core/plugins";
import type { PluginEventCallbackResult } from "@routier/core/results";
import { s, type InferType } from "@routier/core/schema";
import { uuid } from "@routier/core/utilities";
import { DataStore } from "@routier/datastore";
import { MemoryPlugin } from "@routier/memory-plugin";
import type { subscriptionChart } from "../../charts/subscription";
import type { EventOf, StateOf } from "./chart";
import type { ChartAdapter } from "./runPath";

const liveSchema = s.define("liveRows", { id: s.string().key(), name: s.string() }).compile();

export type LiveRow = InferType<typeof liveSchema>;

export class LiveStore extends DataStore {
    rows = this.collection(liveSchema).proxy().create();
}

class HeldReads extends MemoryPlugin {
    held: (() => void)[] = [];

    override query<TRoot extends {}, TShape = TRoot>(event: DbPluginQueryEvent<TRoot, TShape>, done: PluginEventCallbackResult<ITranslatedValue<TShape>>): void {
        super.query(event, result => {
            this.held.push(() => done(result));
        });
    }
}

export type Subscribe = (store: LiveStore, deliver: (rows: number) => void) => () => void;

type Subject = {
    plugin: HeldReads;
    subscriber: LiveStore;
    writer: LiveStore;
    deliveries: number[];
    deliveredAtDispose: number | null;
    dispose: (() => void) | null;
    written: number;
};

const WAIT_MS = 250;

const waitFor = async (done: () => boolean) => {
    const giveUpAt = Date.now() + WAIT_MS;
    while (!done() && Date.now() < giveUpAt) {
        await new Promise(resolve => setTimeout(resolve, 5));
    }
};

const lastDelivery = (subject: Subject) => subject.deliveries[subject.deliveries.length - 1];

const expectNothingAfterDispose = (subject: Subject) => {
    expect(subject.deliveries).toHaveLength(subject.deliveredAtDispose ?? -1);
};

export const subscriptionAdapter = (
    subscribe: Subscribe,
): ChartAdapter<StateOf<typeof subscriptionChart>, EventOf<typeof subscriptionChart>, Subject> => ({
    start: () => {
        const database = `live-${uuid(8)}`;
        const plugin = new HeldReads(database);
        return { plugin, subscriber: new LiveStore(plugin), writer: new LiveStore(new MemoryPlugin(database)), deliveries: [], deliveredAtDispose: null, dispose: null, written: 0 };
    },
    stop: subject => {
        subject.dispose?.();
        subject.subscriber[Symbol.dispose]();
        subject.writer[Symbol.dispose]();
    },
    events: {
        SUBSCRIBE: async subject => {
            subject.dispose = subscribe(subject.subscriber, rows => subject.deliveries.push(rows));
            await waitFor(() => subject.plugin.held.length > 0);
        },
        RESOLVE: async subject => {
            const before = subject.deliveries.length;
            for (const release of subject.plugin.held.splice(0)) {
                release();
            }
            await waitFor(() => subject.deliveries.length > before);
        },
        CHANGE: async subject => {
            subject.written += 1;
            await subject.writer.rows.addAsync({ id: `r${subject.written}`, name: `row ${subject.written}` });
            await subject.writer.saveChangesAsync();
            await waitFor(() => subject.plugin.held.length > 0);
        },
        DISPOSE: subject => {
            subject.dispose?.();
            subject.dispose = null;
            subject.deliveredAtDispose = subject.deliveries.length;
        },
    },
    states: {
        idle: subject => {
            expect(subject.deliveries).toEqual([]);
            expect(subject.plugin.held).toHaveLength(0);
        },
        loading: subject => {
            expect(subject.deliveries).toEqual([]);
            expect(subject.plugin.held).toHaveLength(1);
        },
        live: subject => {
            expect(lastDelivery(subject)).toBe(subject.written);
            expect(subject.plugin.held).toHaveLength(0);
        },
        recomputing: subject => {
            expect(lastDelivery(subject)).toBeLessThan(subject.written);
            expect(subject.plugin.held).toHaveLength(1);
        },
        abandoned: subject => {
            expectNothingAfterDispose(subject);
            expect(subject.plugin.held).toHaveLength(1);
        },
        disposed: subject => {
            expectNothingAfterDispose(subject);
            expect(subject.plugin.held).toHaveLength(0);
        },
    },
});
