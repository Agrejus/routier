import { BulkPersistResult } from "@routier/core/collections";
import { DbPluginBulkPersistEvent, DbPluginEvent, DbPluginQueryEvent, IDbPlugin, ITranslatedValue } from "@routier/core/plugins";
import { PluginEventCallbackPartialResult, PluginEventCallbackResult, PluginEventResult } from "@routier/core/results";
import { CompiledSchema, s } from "@routier/core/schema";
import { uuid } from "@routier/core/utilities";
import { MemoryPlugin } from "@routier/memory-plugin";
import { DataStore } from "../DataStore";
import { DeriveCallback, DeriveResponse } from "./types";

export const mirrorSchema = s.define("view_unit_mirror", {
    id: s.string().key(),
    label: s.string(),
}).compile();

export const historySchema = s.define("view_unit_history", {
    label: s.string(),
}).modify(x => ({
    id: x.computed(entity => entity.label).tracked().key(),
})).compile();

export const mixedKeySchema = s.define("view_unit_mixed", {
    tenant: s.string().key(),
    label: s.string(),
}).modify(x => ({
    version: x.computed(entity => entity.label).tracked().key(),
})).compile();

export type MirrorRow = typeof mirrorSchema extends CompiledSchema<infer T> ? T : never;
export type HistoryRow = typeof historySchema extends CompiledSchema<infer T> ? T : never;
export type MixedRow = typeof mixedKeySchema extends CompiledSchema<infer T> ? T : never;

export class Feed<TEntity extends {}> {
    unsubscribes = 0;
    throwOnDerive = false;
    private readonly response: "function" | "array";
    private callback: DeriveCallback<TEntity> | null = null;

    constructor(response: "function" | "array") {
        this.response = response;
    }

    readonly derive = (callback: DeriveCallback<TEntity>): DeriveResponse => {
        if (this.throwOnDerive) {
            throw new Error("derive failed");
        }
        this.callback = callback;
        const stop = () => {
            this.unsubscribes++;
        };
        return this.response === "function" ? stop : [stop, stop];
    };

    emit(data: Parameters<DeriveCallback<TEntity>>[0]): void {
        this.callback?.(data);
    }
}

export type UpdateWrite = { readonly label: string; readonly changeType: string };

export type Write = {
    readonly schema: string;
    readonly source: string;
    readonly action: string;
    readonly adds: readonly string[];
    readonly updates: readonly UpdateWrite[];
    readonly removes: readonly string[];
};

const labelOf = (row: Record<string, unknown>): string => String(row["label"]);

export class RecordingPlugin implements IDbPlugin {
    readonly writes: Write[] = [];
    failPersists = 0;
    failQueries = false;
    holding = false;
    emptyResults = false;
    private readonly held: (() => void)[] = [];
    private readonly inner: IDbPlugin;

    constructor(inner: IDbPlugin) {
        this.inner = inner;
    }

    get databaseName(): string {
        return this.inner.databaseName;
    }

    query<TRoot extends {}, TShape = TRoot>(event: DbPluginQueryEvent<TRoot, TShape>, done: PluginEventCallbackResult<ITranslatedValue<TShape>>): void {
        if (this.failQueries) {
            done(PluginEventResult.error(event.id, new Error("read failed")));
            return;
        }
        this.inner.query(event, result => {
            if (this.holding) {
                this.held.push(() => done(result));
                return;
            }
            done(result);
        });
    }

    release(): void {
        this.holding = false;
        for (const release of this.held.splice(0)) {
            release();
        }
    }

    get heldReads(): number {
        return this.held.length;
    }

    bulkPersist(event: DbPluginBulkPersistEvent, done: PluginEventCallbackPartialResult<BulkPersistResult>): void {
        for (const [schemaId, changes] of event.operation) {
            this.writes.push({
                schema: String(schemaId),
                source: event.source,
                action: event.action,
                adds: changes.adds.map(labelOf),
                updates: changes.updates.map(update => ({ label: labelOf(update.entity), changeType: update.changeType })),
                removes: changes.removes.map(labelOf),
            });
        }
        if (this.failPersists > 0) {
            this.failPersists--;
            done(PluginEventResult.error(event.id, new Error("write failed")));
            return;
        }
        if (this.emptyResults) {
            const empty = new BulkPersistResult();
            for (const schemaId of event.operation.keys()) {
                empty.resolve(schemaId);
            }
            done(PluginEventResult.success(event.id, empty));
            return;
        }
        this.inner.bulkPersist(event, done);
    }

    destroy(event: DbPluginEvent, done: PluginEventCallbackResult<never>): void {
        this.inner.destroy(event, done);
    }
}

export const until = async (check: () => boolean): Promise<void> => {
    const giveUpAt = Date.now() + 2000;
    while (!check() && Date.now() < giveUpAt) {
        await new Promise(resolve => setTimeout(resolve, 5));
    }
};

export const pause = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 30));

export const openViews = (response: "function" | "array" = "function") => {
    const plugin = new RecordingPlugin(new MemoryPlugin(`view-unit-${uuid(8)}`));
    const feeds = { mirror: new Feed<MirrorRow>(response), history: new Feed<HistoryRow>(response), mixed: new Feed<MixedRow>(response) };

    class ViewStore extends DataStore {
        mirror = this.view(mirrorSchema).derive(feeds.mirror.derive).create();
        history = this.view(historySchema).derive(feeds.history.derive).create();
        mixed = this.view(mixedKeySchema).derive(feeds.mixed.derive).create();
    }

    return { plugin, feeds, store: new ViewStore(plugin) };
};
