import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { BulkPersistResult } from "@routier/core/collections";
import { DbPluginBulkPersistEvent, DbPluginEvent, DbPluginQueryEvent, IDbPlugin, ITranslatedValue } from "@routier/core/plugins";
import { ScheduledPlugin } from "@routier/core/plugins/scheduledPlugin.test.helpers";
import { PluginEventCallbackPartialResult, PluginEventCallbackResult } from "@routier/core/results";
import { CompiledSchema, s } from "@routier/core/schema";
import { MemoryPlugin } from "@routier/memory-plugin";
import { DataStore } from "../DataStore";
import { DeriveCallback, DeriveResponse } from "./types";

const mirrorSchema = s.define("view_schedule_mirror", {
    id: s.string().key(),
    label: s.string(),
}).compile();

const historySchema = s.define("view_schedule_history", {
    label: s.string(),
}).modify(x => ({
    id: x.computed(entity => entity.label).tracked().key(),
})).compile();

type MirrorRoot = typeof mirrorSchema extends CompiledSchema<infer T> ? T : never;
type HistoryRoot = typeof historySchema extends CompiledSchema<infer T> ? T : never;

class Feed<TEntity extends {}> {
    private callback: DeriveCallback<TEntity> | null = null;

    readonly derive = (callback: DeriveCallback<TEntity>): DeriveResponse => {
        this.callback = callback;
        return () => undefined;
    };

    emit(data: Parameters<DeriveCallback<TEntity>>[0]): void {
        this.callback?.(data);
    }
}

type ViewWrite = { readonly schema: string; readonly labels: readonly string[]; readonly afterDispose: boolean };

class ViewWriteLog implements IDbPlugin {
    readonly writes: ViewWrite[] = [];
    readonly disposed = new Set<string>();
    inFlight = 0;
    mostAtOnce = 0;
    private readonly inner: IDbPlugin;

    constructor(inner: IDbPlugin) {
        this.inner = inner;
    }

    get databaseName(): string {
        return this.inner.databaseName;
    }

    query<TRoot extends {}, TShape = TRoot>(event: DbPluginQueryEvent<TRoot, TShape>, done: PluginEventCallbackResult<ITranslatedValue<TShape>>): void {
        this.inner.query(event, done);
    }

    bulkPersist(event: DbPluginBulkPersistEvent, done: PluginEventCallbackPartialResult<BulkPersistResult>): void {
        for (const [schemaId, changes] of event.operation) {
            const rows = [...changes.adds, ...changes.updates.map(update => update.entity)];
            this.writes.push({ schema: String(schemaId), labels: rows.map(row => String(row["label"])), afterDispose: this.disposed.has(String(schemaId)) });
        }
        this.inFlight++;
        this.mostAtOnce = Math.max(this.mostAtOnce, this.inFlight);
        this.inner.bulkPersist(event, result => {
            this.inFlight--;
            done(result);
        });
    }

    destroy(event: DbPluginEvent, done: PluginEventCallbackResult<never>): void {
        this.inner.destroy(event, done);
    }
}

let databases = 0;

const openStore = (scheduler: fc.Scheduler) => {
    databases++;
    const log = new ViewWriteLog(new ScheduledPlugin(new MemoryPlugin(`view-schedule-${databases}`), scheduler));
    const mirror = new Feed<MirrorRoot>();
    const history = new Feed<HistoryRoot>();

    class ViewStore extends DataStore {
        mirror = this.view(mirrorSchema).derive(mirror.derive).create();
        history = this.view(historySchema).derive(history.derive).create();
    }

    return { log, store: new ViewStore(log), feeds: { mirror, history } };
};

const saveThenDispose = async (scheduler: fc.Scheduler): Promise<ViewWriteLog> => {
    const { log, store, feeds } = openStore(scheduler);
    const saved = scheduler.schedule(Promise.resolve("save"), "save").then(() => {
        feeds.mirror.emit([{ id: "row", label: "v0" }]);
        feeds.history.emit([{ label: "v0" }]);
    });
    const disposed = scheduler.schedule(Promise.resolve("dispose"), "dispose").then(() => {
        log.disposed.add(String(historySchema.id));
        store.history.dispose();
    });
    await scheduler.waitFor(Promise.all([saved, disposed]));
    await scheduler.waitIdle();
    return log;
};

describe("View under scheduled interleavings", () => {
    it("never writes two views at once and ends on every saved snapshot", async () => {
        await fc.assert(fc.asyncProperty(fc.scheduler(), fc.integer({ min: 1, max: 4 }), async (scheduler, saves) => {
            const { log, store, feeds } = openStore(scheduler);
            const labels = Array.from({ length: saves }, (_, index) => `v${index}`);

            const { task } = scheduler.scheduleSequence(labels.map(label => ({
                label: `save ${label}`,
                builder: () => {
                    feeds.mirror.emit([{ id: "row", label }]);
                    feeds.history.emit([{ label }]);
                    return Promise.resolve(label);
                },
            })));
            await scheduler.waitFor(task);
            await scheduler.waitIdle();

            const mirrored = log.writes.filter(write => write.schema === String(mirrorSchema.id)).flatMap(write => write.labels);
            expect(log.mostAtOnce).toBe(1);
            expect(mirrored).toEqual([...mirrored].sort());
            expect((await scheduler.waitFor(store.mirror.toArrayAsync())).map(row => row.label)).toEqual([labels[labels.length - 1]]);
            expect((await scheduler.waitFor(store.history.toArrayAsync())).map(row => row.label).sort()).toEqual(labels);
        }));
    });

    it("drops a write still queued behind another view's when its view is disposed", async () => {
        const scheduler = fc.schedulerFor([1, 3, 5, 4, 7, 2, 6, 8, 9, 10]);

        const log = await saveThenDispose(scheduler);

        expect(log.writes.map(write => write.schema)).toEqual([String(mirrorSchema.id)]);
    });

    it("writes nothing for a view once it is disposed", async () => {
        await fc.assert(fc.asyncProperty(fc.scheduler(), async scheduler => {
            const log = await saveThenDispose(scheduler);

            expect(log.writes.filter(write => write.afterDispose)).toEqual([]);
        }));
    });
});
