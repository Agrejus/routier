import fc from "fast-check";
import { BulkPersistResult, MemoryDataCollection } from "../collections";
import { PluginEventCallbackPartialResult, PluginEventCallbackResult, PluginEventResult } from "../results";
import { CompiledSchema, SchemaId } from "../schema";
import { EphemeralDataPlugin } from "./EphemeralDataPlugin";
import { ITranslatedValue } from "./translators";
import { DbPluginBulkPersistEvent, DbPluginEvent, DbPluginQueryEvent, IDbPlugin } from "./types";

export class SharedMemoryPlugin extends EphemeralDataPlugin {
    private readonly collections = new Map<SchemaId, MemoryDataCollection>();

    constructor() {
        super("scheduled-test-db");
    }

    protected resolveCollection<TEntity extends {}>(schema: CompiledSchema<TEntity>): MemoryDataCollection {
        const found = this.collections.get(schema.id);

        if (found != null) {
            return found;
        }

        const created = new MemoryDataCollection(schema);
        this.collections.set(schema.id, created);

        return created;
    }

    storedRows<TEntity extends {}>(schema: CompiledSchema<TEntity>): readonly Record<string, unknown>[] {
        return this.resolveCollection(schema).records;
    }

    destroy(event: DbPluginEvent, done: PluginEventCallbackResult<never>): void {
        done(PluginEventResult.success(event.id));
    }
}

export class ScheduledPlugin implements IDbPlugin {
    private readonly inner: IDbPlugin;
    private readonly scheduler: fc.Scheduler;

    constructor(inner: IDbPlugin, scheduler: fc.Scheduler) {
        this.inner = inner;
        this.scheduler = scheduler;
    }

    get databaseName(): string {
        return this.inner.databaseName;
    }

    query<TRoot extends {}, TShape = TRoot>(
        event: DbPluginQueryEvent<TRoot, TShape>,
        done: PluginEventCallbackResult<ITranslatedValue<TShape>>
    ): void {
        this.later(`query ${event.id} runs`, () => this.inner.query(event, result => this.later(`query ${event.id} answers`, () => done(result))));
    }

    bulkPersist(event: DbPluginBulkPersistEvent, done: PluginEventCallbackPartialResult<BulkPersistResult>): void {
        this.later(`persist ${event.id} runs`, () => this.inner.bulkPersist(event, result => this.later(`persist ${event.id} answers`, () => done(result))));
    }

    destroy(event: DbPluginEvent, done: PluginEventCallbackResult<never>): void {
        this.inner.destroy(event, done);
    }

    private later(label: string, step: () => void): void {
        void this.scheduler.schedule(Promise.resolve(label), label).then(step);
    }
}
