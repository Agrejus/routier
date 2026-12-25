import { describe, expect, it } from "@jest/globals";
import { Result } from "@routier/core/results";
import { subscriptionChart } from "../../charts/subscription";
import { transitionsFrom, type EventOf, type StateOf } from "./chart";
import type { ChartPath } from "./paths";
import { runPath } from "./runPath";
import { subscriptionAdapter, type Subscribe } from "./subscriptionAdapter";

type SubscriptionPath = ChartPath<StateOf<typeof subscriptionChart>, EventOf<typeof subscriptionChart>>;

const pathOf = (...events: EventOf<typeof subscriptionChart>[]): SubscriptionPath => {
    let state: StateOf<typeof subscriptionChart> = subscriptionChart.initial;
    return events.map(event => {
        const transition = transitionsFrom(subscriptionChart, state).find(([, candidate]) => candidate === event);
        if (transition === undefined) {
            throw new Error(`no ${event} from ${state}`);
        }
        state = transition[2];
        return transition;
    });
};

const live: Subscribe = (store, deliver) =>
    store.rows.subscribe().toArray(result => deliver(result.ok === Result.SUCCESS ? result.data.length : -1));

const later = (work: () => void) => setTimeout(work, 20);

const run = (subscribe: Subscribe, path: SubscriptionPath) => runPath(subscriptionChart, subscriptionAdapter(subscribe), path);

describe("subscriptionAdapter", () => {
    it("passes a live query through several changes", async () => {
        await expect(run(live, pathOf("SUBSCRIBE", "RESOLVE", "CHANGE", "RESOLVE", "CHANGE", "RESOLVE"))).resolves.toBeUndefined();
    });

    it("waits for a subscriber that starts its query late", async () => {
        const deferred: Subscribe = (store, deliver) => {
            let dispose = (): void => undefined;
            later(() => {
                dispose = live(store, deliver);
            });
            return () => dispose();
        };

        await expect(run(deferred, pathOf("SUBSCRIBE"))).resolves.toBeUndefined();
    });

    it("waits for a subscriber that delivers late", async () => {
        const deferred: Subscribe = (store, deliver) => live(store, rows => later(() => deliver(rows)));

        await expect(run(deferred, pathOf("SUBSCRIBE", "RESOLVE"))).resolves.toBeUndefined();
    });

    it("fails a subscriber that delivers before its query answers", async () => {
        const eager: Subscribe = (store, deliver) => {
            deliver(0);
            return live(store, deliver);
        };

        await expect(run(eager, pathOf("SUBSCRIBE"))).rejects.toThrow("in loading after idle -SUBSCRIBE->");
    });

    it("fails a subscriber that delivers the wrong row count", async () => {
        const miscounting: Subscribe = (store, deliver) => live(store, rows => deliver(rows + 1));

        await expect(run(miscounting, pathOf("SUBSCRIBE", "RESOLVE"))).rejects.toThrow("in live after loading -RESOLVE->");
    });

    it("fails a subscriber that does not query again after a change", async () => {
        const oneShot: Subscribe = (store, deliver) => {
            store.rows.toArray(result => deliver(result.ok === Result.SUCCESS ? result.data.length : -1));
            return () => undefined;
        };

        await expect(run(oneShot, pathOf("SUBSCRIBE", "RESOLVE", "CHANGE"))).rejects.toThrow("in recomputing after live -CHANGE->");
    });

    it("fails a subscriber that delivers after it was disposed", async () => {
        const lingering: Subscribe = (store, deliver) => {
            const dispose = live(store, deliver);
            return () => {
                dispose();
                queueMicrotask(() => deliver(0));
            };
        };

        await expect(run(lingering, pathOf("SUBSCRIBE", "DISPOSE"))).rejects.toThrow("in abandoned after loading -DISPOSE->");
    });

    it("disposes the subscription when it stops", async () => {
        const disposed: string[] = [];
        const tracked: Subscribe = (store, deliver) => {
            const dispose = live(store, deliver);
            return () => {
                disposed.push("disposed");
                dispose();
            };
        };

        await run(tracked, pathOf("SUBSCRIBE", "RESOLVE"));

        expect(disposed).toEqual(["disposed"]);
    });
});
