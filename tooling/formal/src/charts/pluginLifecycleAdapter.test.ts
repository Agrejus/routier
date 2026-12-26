import { describe, expect, it } from "@jest/globals";
import type { BulkPersistResult } from "@routier/core/collections";
import type { DbPluginBulkPersistEvent, DbPluginEvent, DbPluginQueryEvent, ITranslatedValue } from "@routier/core/plugins";
import { PluginEventResult, type PluginEventCallbackPartialResult, type PluginEventCallbackResult } from "@routier/core/results";
import { uuid } from "@routier/core/utilities";
import { MemoryPlugin } from "@routier/memory-plugin";
import { pluginLifecycleChart } from "../../charts/pluginLifecycle";
import { transitionsFrom, type EventOf, type StateOf } from "./chart";
import type { ChartPath } from "./paths";
import { pluginLifecycleAdapter } from "./pluginLifecycleAdapter";
import { runPath } from "./runPath";

type Fault = "none" | "loseWrites" | "failQuery" | "failWrite" | "failDestroy" | "keepOnDestroy";
type LifecyclePath = ChartPath<StateOf<typeof pluginLifecycleChart>, EventOf<typeof pluginLifecycleChart>>;

class FaultyPlugin extends MemoryPlugin {
    private readonly fault: Fault;
    private readonly seen: string[];

    constructor(name: string, fault: Fault, seen: string[]) {
        super(name);
        this.fault = fault;
        this.seen = seen;
    }

    override query<TRoot extends {}, TShape = TRoot>(event: DbPluginQueryEvent<TRoot, TShape>, done: PluginEventCallbackResult<ITranslatedValue<TShape>>): void {
        this.seen.push(`${event.source} ${event.action} explain=${String(event.explain)} executed=${event.executedQueries.length}`);
        if (this.fault === "failQuery") {
            done(PluginEventResult.error(event.id, new Error("query failed")));
            return;
        }
        super.query(event, done);
    }

    override bulkPersist(event: DbPluginBulkPersistEvent, done: PluginEventCallbackPartialResult<BulkPersistResult>): void {
        this.seen.push(`${event.source} ${event.action} ${JSON.stringify([...event.operation.values()].flatMap(changes => changes.adds))}`);
        if (this.fault === "failWrite") {
            done(PluginEventResult.error(event.id, new Error("persist failed")));
            return;
        }
        if (this.fault === "loseWrites") {
            new MemoryPlugin(`lost-${uuid(8)}`).bulkPersist(event, done);
            return;
        }
        super.bulkPersist(event, done);
    }

    override destroy(event: DbPluginEvent, done: PluginEventCallbackResult<never>): void {
        this.seen.push(`${event.source} ${event.action}`);
        if (this.fault === "failDestroy") {
            done(PluginEventResult.error(event.id, new Error("destroy failed")));
            return;
        }
        if (this.fault === "keepOnDestroy") {
            done(PluginEventResult.success(event.id));
            return;
        }
        super.destroy(event, done);
    }
}

const pathOf = (...events: EventOf<typeof pluginLifecycleChart>[]): LifecyclePath => {
    let state: StateOf<typeof pluginLifecycleChart> = pluginLifecycleChart.initial;
    return events.map(event => {
        const transition = transitionsFrom(pluginLifecycleChart, state).find(([, candidate]) => candidate === event);
        if (transition === undefined) {
            throw new Error(`no ${event} from ${state}`);
        }
        state = transition[2];
        return transition;
    });
};

const lifecycle = (fault: Fault, name = `lifecycle-${uuid(8)}`) => {
    const seen: string[] = [];
    const removed: string[] = [];
    const adapter = pluginLifecycleAdapter(() => ({ open: () => new FaultyPlugin(name, fault, seen), remove: () => { removed.push(name); } }));
    return { adapter, seen, removed, run: (path: LifecyclePath) => runPath(pluginLifecycleChart, adapter, path) };
};

describe("pluginLifecycleAdapter", () => {
    it("passes a plugin that keeps its writes and empties on destroy", async () => {
        await expect(lifecycle("none").run(pathOf("WRITE", "START_WRITE", "SETTLE", "DESTROY", "WRITE"))).resolves.toBeUndefined();
    });

    it("fails a plugin that loses its writes", async () => {
        await expect(lifecycle("loseWrites").run(pathOf("WRITE"))).rejects.toThrow("in ready after created -WRITE->");
    });

    it("fails a plugin whose new database already holds rows", async () => {
        const name = `lifecycle-${uuid(8)}`;
        await lifecycle("failDestroy", name).run(pathOf("WRITE"));

        await expect(lifecycle("none", name).run([])).rejects.toThrow("in created at start");
    });

    it("fails a plugin that keeps its rows after destroy", async () => {
        await expect(lifecycle("keepOnDestroy").run(pathOf("WRITE", "DESTROY"))).rejects.toThrow("in destroyed after ready -DESTROY->");
    });

    it.each([
        ["a query", "failQuery" as const, [], "in created at start: query failed"],
        ["a write", "failWrite" as const, pathOf("WRITE"), "WRITE from created: persist failed"],
        ["a destroy", "failDestroy" as const, pathOf("DESTROY"), "DESTROY from created: destroy failed"],
        ["a write in flight", "failWrite" as const, pathOf("START_WRITE", "SETTLE"), "SETTLE from busy"],
    ])("fails when %s errors", async (_label, fault, path, message) => {
        await expect(lifecycle(fault).run(path)).rejects.toThrow(message);
    });

    it("stops by destroying the plugin and removing the database", async () => {
        const run = lifecycle("none");
        await run.run(pathOf("WRITE"));

        expect([run.seen.at(-1), run.removed.length]).toEqual(["lifecycleChart destroy", 1]);
    });

    it("asks the plugin for plain queries and named rows", async () => {
        const run = lifecycle("none");
        await run.run(pathOf("WRITE"));

        expect(run.seen).toEqual([
            "lifecycleChart query explain=false executed=0",
            "lifecycleChart query explain=false executed=0",
            "lifecycleChart persist [{\"id\":\"r1\",\"name\":\"row r1\"}]",
            "lifecycleChart query explain=false executed=0",
            "lifecycleChart query explain=false executed=0",
            "lifecycleChart destroy",
        ]);
    });
});
