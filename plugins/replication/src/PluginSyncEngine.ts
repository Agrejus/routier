import type {
    IDbPlugin,
    DbPluginEvent,
    DbPluginQueryEvent,
    DbPluginBulkPersistEvent,
    ITranslatedValue,
} from "@routier/core/plugins";
import type {
    PluginEventCallbackPartialResult,
    PluginEventCallbackResult,
    PluginEventPartialResultType,
    PluginEventResultType,
    PluginEventSuccessType,
} from "@routier/core/results";
import { PluginEventResult, Result } from "@routier/core/results";
import type { BulkPersistResult } from "@routier/core/collections";
import { BulkPersistChanges } from "@routier/core/collections";
import { logger, resolveBulkPersistChanges } from "@routier/core/utilities";
import { carriesEtags, withoutEtags, withSourceEtags, type EtagOwner } from "./mirrorEtags";
import { mirrorRowKeys } from "./mirrorRowKeys";
import { RowWriteOrder } from "./rowWriteOrder";


type MirrorTarget = { plugin: IDbPlugin; mirrorEvent: DbPluginBulkPersistEvent };

export type MirrorErrorContext = { plugin: IDbPlugin; eventId: string; event: DbPluginBulkPersistEvent };

export type QueryFailureMode = "surface-first" | "surface-last";
export type MirrorFailureMode = "surface" | "swallow";
export type PersistAckMode = "after-source" | "after-all";
export type DestroyFailureMode = "surface-first" | "surface-last" | "swallow";
export type MirrorPersistPayloadMode = "original-event" | "resolve-from-source-result";

export type PluginSyncEngineOptions = {
    /** Primary read/write plugin. */
    source: IDbPlugin;
    /**
     * Optional ordered list of plugins to try for reads.
     * If omitted, reads use source.
     * @default [source]
     */
    queryPlugins?: IDbPlugin[];
    /**
     * Plugins that should receive mirrored writes after source succeeds.
     * Typical use: write-through from local store to remote sync plugin.
     * @default []
     */
    mirrorPlugins?: IDbPlugin[];
    /**
     * Whether to report success to caller after source only, or after all mirrors settle.
     * - after-source: low-latency optimistic ack.
     * - after-all: transactional-style ack across composition.
     * @default "after-source"
     */
    persistAckMode?: PersistAckMode;
    /**
     * How mirror failures are handled.
     * - swallow: keep success from source and emit hook/log.
     * - surface: fail operation (only meaningful with ackMode=after-all).
     * @default "swallow"
     */
    mirrorFailureMode?: MirrorFailureMode;
    /**
     * When all query routes fail, choose which error to surface.
     * @default "surface-last"
     */
    queryFailureMode?: QueryFailureMode;
    /**
     * Destroy error policy across composed plugins.
     * @default "surface-last"
     */
    destroyFailureMode?: DestroyFailureMode;
    /**
     * Optional hook for swallowed mirror failures (after-source or swallow mode).
     * @default undefined
     */
    onMirrorError?: (error: Error, context: MirrorErrorContext) => void;
    /**
     * Strategy for payload sent to mirror plugins during bulkPersist.
     * - original-event: mirrors receive the same operation payload.
     * - resolve-from-source-result: mirror payload is rebuilt with resolveBulkPersistChanges(...),
     *   useful when source generated ids must be mirrored downstream.
     * @default "original-event"
     */
    mirrorPersistPayloadMode?: MirrorPersistPayloadMode;
    etagOwner?: EtagOwner;
    onMirrorPersisted?: (event: DbPluginBulkPersistEvent, result: BulkPersistResult) => void;
    /**
     * Max time (ms) to wait for a composed plugin to call done() before treating the call
     * as failed. Guards the engine against a plugin that never completes — otherwise one
     * hung plugin stalls every operation routed through it forever. 0 disables.
     * @default 60_000
     */
    pluginCallTimeoutMs?: number;
};

export class PluginSyncEngine implements IDbPlugin {
    private readonly source: IDbPlugin;
    private readonly queryPlugins: IDbPlugin[];
    private readonly mirrorPlugins: IDbPlugin[];
    private readonly persistAckMode: PersistAckMode;
    private readonly mirrorFailureMode: MirrorFailureMode;
    private readonly queryFailureMode: QueryFailureMode;
    private readonly destroyFailureMode: DestroyFailureMode;
    private readonly onMirrorError?: (error: Error, context: MirrorErrorContext) => void;
    private readonly mirrorPersistPayloadMode: MirrorPersistPayloadMode;
    private readonly etagOwner: EtagOwner | undefined;
    private readonly onMirrorPersisted?: (event: DbPluginBulkPersistEvent, result: BulkPersistResult) => void;
    private readonly pluginCallTimeoutMs: number;
    private readonly mirrorRowOrders: RowWriteOrder[];

    /**
     * The SOURCE's name. Mirrors are copies of one database rather than databases in their own
     * right, so the engine identifies itself by what it is a view of.
     */
    get databaseName(): string {
        return this.source.databaseName;
    }

    constructor(options: PluginSyncEngineOptions) {
        this.source = options.source;
        this.queryPlugins = options.queryPlugins?.length ? options.queryPlugins : [options.source];
        this.mirrorPlugins = options.mirrorPlugins ?? [];
        this.persistAckMode = options.persistAckMode ?? "after-source";
        this.mirrorFailureMode = options.mirrorFailureMode ?? "swallow";
        this.queryFailureMode = options.queryFailureMode ?? "surface-last";
        this.destroyFailureMode = options.destroyFailureMode ?? "surface-last";
        this.onMirrorError = options.onMirrorError;
        this.mirrorPersistPayloadMode = options.mirrorPersistPayloadMode ?? "original-event";
        this.etagOwner = options.etagOwner;
        this.onMirrorPersisted = options.onMirrorPersisted;
        this.pluginCallTimeoutMs = options.pluginCallTimeoutMs ?? 60_000;
        this.mirrorRowOrders = this.mirrorPlugins.map(() => new RowWriteOrder());

        if (this.persistAckMode === "after-source" && this.mirrorFailureMode === "surface") {
            logger.warn("[PluginSyncEngine] mirrorFailureMode=surface has no synchronous effect when persistAckMode=after-source; mirror failures are observed via onMirrorError/logging.");
        }
    }

    query<TRoot extends {}, TShape extends any = TRoot>(
        event: DbPluginQueryEvent<TRoot, TShape>,
        done: PluginEventCallbackResult<ITranslatedValue<TShape>>
    ): void {
        this.queryAsync(event, done).catch((err) => {
            done(PluginEventResult.error(event.id, err instanceof Error ? err : new Error(String(err))));
        });
    }

    bulkPersist(
        event: DbPluginBulkPersistEvent,
        done: PluginEventCallbackPartialResult<BulkPersistResult>
    ): void {
        this.bulkPersistAsync(event, done).catch((err) => {
            done(PluginEventResult.error(event.id, err instanceof Error ? err : new Error(String(err))));
        });
    }

    destroy(event: DbPluginEvent, done: PluginEventCallbackResult<never>): void {
        this.destroyAsync(event, done).catch((err) => {
            done(PluginEventResult.error(event.id, err instanceof Error ? err : new Error(String(err))));
        });
    }

    private async queryAsync<TRoot extends {}, TShape extends any = TRoot>(
        event: DbPluginQueryEvent<TRoot, TShape>,
        done: PluginEventCallbackResult<ITranslatedValue<TShape>>
    ) {
        const errors: Error[] = [];

        for (let i = 0; i < this.queryPlugins.length; i++) {
            const plugin = this.queryPlugins[i];
            const result = await this.queryPlugin(plugin, event);

            if (result.ok === Result.SUCCESS) {
                done(result);
                return;
            }

            const error = this.toError(result.error);
            errors.push(error);
            logger.warn("[PluginSyncEngine] query route failed", { routeIndex: i, eventId: event.id, error });
        }

        const fallbackError =
            this.queryFailureMode === "surface-first"
                ? errors[0]
                : errors[errors.length - 1];

        done(PluginEventResult.error(event.id, fallbackError ?? new Error("Query failed in all routes.")));
    }

    private async bulkPersistAsync(
        event: DbPluginBulkPersistEvent,
        done: PluginEventCallbackPartialResult<BulkPersistResult>
    ) {
        const sourceResult = await this.persistPlugin(this.source, this.etagOwner === "mirrors" ? { ...event, etags: "keep" } : event);

        if (sourceResult.ok !== Result.SUCCESS) {
            done(sourceResult);
            return;
        }

        if (this.mirrorPlugins.length === 0) {
            done(sourceResult);
            return;
        }

        const mirrors = this.mirrorPlugins.map((plugin) => ({ plugin, mirrorEvent: this.buildMirrorEvent(event, sourceResult) }));
        const mirrorTasks = mirrors.map(({ plugin, mirrorEvent }, index) => {
            const keys = mirrorRowKeys(mirrorEvent.operation, sourceResult.data, mirrorEvent.schemas);
            return this.mirrorRowOrders[index].run(keys, () => this.persistPlugin(plugin, mirrorEvent).then((result) => {
                if (result.ok === Result.SUCCESS) {
                    this.onMirrorPersisted?.(mirrorEvent, result.data);
                }

                return { plugin, result };
            }));
        });

        if (this.persistAckMode === "after-source") {
            // Return optimistic success quickly; mirrors complete in background.
            done(sourceResult);
            void Promise.allSettled(mirrorTasks).then((outcomes) => {
                outcomes.forEach((outcome, taskIndex) => {
                    if (outcome.status === "fulfilled" && outcome.value.result.ok !== Result.SUCCESS) {
                        this.reportMirrorError(outcome.value.result.error, mirrors[taskIndex], event.id);
                    }
                    if (outcome.status === "rejected") {
                        this.reportMirrorError(outcome.reason, mirrors[taskIndex], event.id);
                    }
                });
            });
            return;
        }

        // after-all mode
        const mirrorResults = await Promise.allSettled(mirrorTasks);
        const errors: Array<{ error: Error; mirror: MirrorTarget }> = [];
        mirrorResults.forEach((outcome, taskIndex) => {
            if (outcome.status === "rejected") {
                errors.push({ error: this.toError(outcome.reason), mirror: mirrors[taskIndex] });
                return;
            }

            if (outcome.value.result.ok !== Result.SUCCESS) {
                errors.push({ error: this.toError(outcome.value.result.error), mirror: mirrors[taskIndex] });
            }
        });

        if (errors.length > 0) {
            if (this.mirrorFailureMode === "swallow") {
                errors.forEach(({ error, mirror }) => this.reportMirrorError(error, mirror, event.id));
                done(sourceResult);
                return;
            }

            done(PluginEventResult.error(event.id, errors[0].error));
            return;
        }

        done(sourceResult);
    }

    private async destroyAsync(event: DbPluginEvent, done: PluginEventCallbackResult<never>) {
        const plugins = this.uniquePlugins();
        const results = await Promise.allSettled(plugins.map((plugin) => this.destroyPlugin(plugin, event)));
        const errors: Error[] = [];

        results.forEach((result) => {
            if (result.status === "rejected") {
                errors.push(this.toError(result.reason));
                return;
            }

            if (result.value.ok === Result.ERROR) {
                errors.push(this.toError(result.value.error));
            }
        });

        if (errors.length === 0 || this.destroyFailureMode === "swallow") {
            done(PluginEventResult.success(event.id));
            return;
        }

        if (this.destroyFailureMode === "surface-first") {
            done(PluginEventResult.error(event.id, errors[0]));
            return;
        }

        done(PluginEventResult.error(event.id, errors[errors.length - 1]));
    }

    private uniquePlugins(): IDbPlugin[] {
        const set = new Set<IDbPlugin>();
        set.add(this.source);
        this.queryPlugins.forEach((p) => set.add(p));
        this.mirrorPlugins.forEach((p) => set.add(p));
        return [...set];
    }

    private reportMirrorError(error: unknown, mirror: MirrorTarget, eventId: string) {
        const resolved = this.toError(error);
        logger.warn("[PluginSyncEngine] mirror persist failed", { databaseName: mirror.plugin.databaseName, eventId, error: resolved });
        try {
            this.onMirrorError?.(resolved, { plugin: mirror.plugin, eventId, event: mirror.mirrorEvent });
        } catch (hookError) {
            logger.error("[PluginSyncEngine] onMirrorError hook threw", { error: hookError });
        }
    }

    private toError(error: unknown): Error {
        return error instanceof Error ? error : new Error(String(error));
    }

    private buildMirrorEvent(
        event: DbPluginBulkPersistEvent,
        sourceResult: PluginEventSuccessType<BulkPersistResult>
    ): DbPluginBulkPersistEvent {
        if (this.etagOwner === "mirrors") {
            const mirrored = this.mirrorPersistPayloadMode === "original-event" ? event : this.resolveMirrorEvent(event, sourceResult);
            return { ...mirrored, operation: withoutEtags(mirrored.operation, mirrored.schemas), etags: "generate" };
        }

        if (carriesEtags(event)) {
            const resolved = this.resolveMirrorEvent(event, sourceResult);
            return { ...resolved, operation: withSourceEtags(resolved.operation, sourceResult.data, resolved.schemas), etags: "keep" };
        }

        const mirrored = this.mirrorPersistPayloadMode === "original-event" ? event : this.resolveMirrorEvent(event, sourceResult);
        return { ...mirrored, etags: "keep" };
    }

    private resolveMirrorEvent(
        event: DbPluginBulkPersistEvent,
        sourceResult: PluginEventSuccessType<BulkPersistResult>
    ): DbPluginBulkPersistEvent {
        const resolvedChanges = new BulkPersistChanges();
        resolveBulkPersistChanges(event, sourceResult.data, resolvedChanges);

        return { ...event, operation: resolvedChanges, reason: event.reason ?? "mirror-resolved" };
    }

    /**
     * Promisifies a plugin call with two guards:
     *  - once: the first done() wins; a plugin that calls back twice cannot double-settle.
     *  - timeout: a plugin that never calls done() resolves to an error result instead of
     *    hanging the engine (and everything awaiting it) forever.
     */
    private guardedCall<T>(
        eventId: string,
        label: string,
        run: (cb: (result: T) => void) => void,
        timeoutResult: (message: string) => T
    ): Promise<T> {
        return new Promise((resolve) => {
            let settled = false;

            const settle = (result: T) => {
                if (settled) {
                    logger.warn("[PluginSyncEngine] plugin called done() more than once; ignoring", { eventId, label });
                    return;
                }
                settled = true;
                if (timer != null) {
                    clearTimeout(timer);
                }
                resolve(result);
            };

            const timer = this.pluginCallTimeoutMs > 0
                ? setTimeout(() => {
                    settle(timeoutResult(`Plugin ${label} did not complete within ${this.pluginCallTimeoutMs}ms`));
                }, this.pluginCallTimeoutMs)
                : null;
            (timer as { unref?: () => void } | null)?.unref?.();

            try {
                run(settle);
            } catch (err) {
                settle(timeoutResult(String(err)));
            }
        });
    }

    private queryPlugin<TRoot extends {}, TShape extends any = TRoot>(
        plugin: IDbPlugin,
        event: DbPluginQueryEvent<TRoot, TShape>
    ): Promise<PluginEventResultType<ITranslatedValue<TShape>>> {
        return this.guardedCall(
            event.id,
            "query",
            (cb) => plugin.query(event, cb),
            (message) => PluginEventResult.error(event.id, new Error(message)) as PluginEventResultType<ITranslatedValue<TShape>>
        );
    }

    private persistPlugin(
        plugin: IDbPlugin,
        event: DbPluginBulkPersistEvent
    ): Promise<PluginEventPartialResultType<BulkPersistResult>> {
        return this.guardedCall(
            event.id,
            "bulkPersist",
            (cb) => plugin.bulkPersist(event, cb),
            (message) => PluginEventResult.error(event.id, new Error(message)) as PluginEventPartialResultType<BulkPersistResult>
        );
    }

    private destroyPlugin(plugin: IDbPlugin, event: DbPluginEvent): Promise<PluginEventResultType<never>> {
        return this.guardedCall(
            event.id,
            "destroy",
            (cb) => plugin.destroy(event, cb),
            (message) => PluginEventResult.error(event.id, new Error(message)) as PluginEventResultType<never>
        );
    }
}

