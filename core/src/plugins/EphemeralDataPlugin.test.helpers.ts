import { BulkPersistChanges, BulkPersistResult, MemoryDataCollection, SchemaCollection } from "../collections";
import { CallbackResult, PluginEventCallbackResult, PluginEventPartialResultType, PluginEventResult, PluginEventResultType, Result } from "../results";
import { CompiledSchema, InferType, SchemaId } from "../schema";
import { EphemeralDataPlugin } from "./EphemeralDataPlugin";
import { ExecutedQuery } from "./query/explain";
import { Query } from "./query/Query";
import { QueryOptionsCollection } from "./query/QueryOptionsCollection";
import { ITranslatedValue } from "./translators";
import { DbPluginEvent } from "./types";

export type SaveBehaviour = "succeed" | "fail" | "throw";

export type CollectionScript = { readable: boolean; saving: SaveBehaviour; rejectedId?: string };

const ordinary: CollectionScript = { readable: true, saving: "succeed" };

export class ScriptedCollection extends MemoryDataCollection {
    saves = 0;

    constructor(schema: CompiledSchema<{}>, private readonly script: CollectionScript) {
        super(schema);
    }

    override add(item: Record<string, unknown>) {
        if (this.script.rejectedId != null && item["id"] === this.script.rejectedId) {
            throw new Error(`add rejected: ${String(item["id"])}`);
        }

        super.add(item);
    }

    override load(done: CallbackResult<never>) {
        done(this.script.readable ? Result.success() : Result.error(new Error("unreadable")));
    }

    override save(done: CallbackResult<never>) {
        this.saves++;

        if (this.script.saving === "throw") {
            throw new Error("save threw");
        }

        done(this.script.saving === "fail" ? Result.error(new Error("save failed")) : Result.success());
    }
}

export class ScriptedPlugin extends EphemeralDataPlugin {
    private readonly collections = new Map<SchemaId, ScriptedCollection>();

    constructor(
        private readonly scripts: ReadonlyMap<SchemaId, CollectionScript> = new Map(),
        private readonly storageShape = true
    ) {
        super("ephemeral-scripted-db");
    }

    protected override get holdsStorageShape(): boolean {
        return this.storageShape;
    }

    protected resolveCollection<TEntity extends {}>(schema: CompiledSchema<TEntity>): ScriptedCollection {
        const found = this.collections.get(schema.id);

        if (found != null) {
            return found;
        }

        const created = new ScriptedCollection(schema, this.scripts.get(schema.id) ?? ordinary);
        this.collections.set(schema.id, created);

        return created;
    }

    collectionOf<TEntity extends {}>(schema: CompiledSchema<TEntity>): ScriptedCollection {
        return this.resolveCollection(schema);
    }

    destroy(event: DbPluginEvent, done: PluginEventCallbackResult<never>): void {
        done(PluginEventResult.success(event.id));
    }
}

export const schemasOf = (...schemas: CompiledSchema<{}>[]): SchemaCollection => {
    const collection = new SchemaCollection();

    for (const schema of schemas) {
        collection.set(schema.id, schema);
    }

    return collection;
};

export type QueryRun<TShape> = {
    result: PluginEventResultType<ITranslatedValue<TShape>>;
    executed: ExecutedQuery[];
    options: QueryOptionsCollection<TShape>;
};

export const runQuery = <TRoot extends {}, TShape = InferType<TRoot>>(
    plugin: EphemeralDataPlugin,
    schema: CompiledSchema<TRoot>,
    schemas: SchemaCollection,
    build: (options: QueryOptionsCollection<TShape>) => void
): Promise<QueryRun<TShape>> => {
    const options = new QueryOptionsCollection<TShape>();
    build(options);

    const executed: ExecutedQuery[] = [];

    return new Promise(resolve => plugin.query({
        id: "q",
        operation: new Query(options, schema),
        schemas,
        source: "test",
        action: "query",
        explain: true,
        executedQueries: executed,
    }, result => resolve({ result, executed, options })));
};

export const runPersist = (
    plugin: EphemeralDataPlugin,
    schemas: SchemaCollection,
    build: (operation: BulkPersistChanges) => void
): Promise<PluginEventPartialResultType<BulkPersistResult>> => {
    const operation = new BulkPersistChanges();
    build(operation);

    return new Promise(resolve => plugin.bulkPersist({ id: "p", operation, schemas, source: "test", action: "persist" }, resolve));
};

export const errorOf = <T>(result: PluginEventResultType<T> | PluginEventPartialResultType<T>): Error | null =>
    result.ok === "error" ? result.error : null;
