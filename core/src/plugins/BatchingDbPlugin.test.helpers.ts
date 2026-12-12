import { BulkPersistChanges, BulkPersistResult, SchemaCollection } from "../collections";
import { PluginEventCallbackPartialResult, PluginEventCallbackResult } from "../results";
import { CompiledSchema, s } from "../schema";
import { Query, QueryOptionsCollection } from "./query";
import { ITranslatedValue } from "./translators";
import { DbPluginBulkPersistEvent, DbPluginEvent, DbPluginQueryEvent, IDbPlugin } from "./types";

export const tables = {
    left: s.define("batching_schedule_left", { id: s.string().key(), name: s.string() }).compile(),
    right: s.define("batching_schedule_right", { id: s.string().key(), name: s.string() }).compile(),
};

export type Table = keyof typeof tables;

type Root = typeof tables.left extends CompiledSchema<infer T> ? T : never;

type Row = { id: string; name: string };

export type PlannedWrite = {
    readonly name: string;
    readonly tables: readonly Table[];
    readonly isRejected: boolean;
};

const schemas = new SchemaCollection();
schemas.set(tables.left.id, tables.left);
schemas.set(tables.right.id, tables.right);

export const SEED = "seed";

export const seedEvent = (): DbPluginBulkPersistEvent => {
    const operation = new BulkPersistChanges();
    for (const table of Object.values(tables)) {
        operation.resolve<Root>(table.id).adds.push({ id: SEED, name: SEED });
    }
    return { id: SEED, operation, schemas, source: "test", action: "persist" };
};

export const writeEvent = (write: PlannedWrite): DbPluginBulkPersistEvent => {
    const operation = new BulkPersistChanges();
    for (const table of write.tables) {
        const changes = operation.resolve<Root>(tables[table].id);
        changes.adds.push({ id: write.name, name: write.name });
        if (write.isRejected) {
            changes.updates.push({
                entity: { id: SEED, name: write.name },
                changeType: "markedDirty",
                delta: { name: write.name },
                concurrency: { column: "name", expected: "stale" },
            });
        }
    }
    return { id: write.name, operation, schemas, source: "test", action: "persist" };
};

export const readEvent = (id: string, table: Table): DbPluginQueryEvent<Root, Row[]> => ({
    id,
    operation: new Query(new QueryOptionsCollection<Row[]>(), tables[table]),
    schemas,
    source: "test",
    action: "query",
    explain: false,
    executedQueries: [],
});

export const namesIn = (rows: readonly Row[]): readonly string[] =>
    rows.map(row => row.id).filter(id => id !== SEED).sort();

export type Application = { readonly schema: string; readonly name: string };

export class AppliedWrites implements IDbPlugin {
    readonly calls: (readonly string[])[] = [];
    readonly applications: Application[] = [];
    inFlight = 0;
    destroyedWhileWriting = false;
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
        const names = new Set<string>();
        this.inFlight++;
        this.inner.bulkPersist(event, result => {
            this.inFlight--;
            for (const [schemaId, changes] of event.operation) {
                for (const add of changes.adds) {
                    const name = String(add["id"]);
                    names.add(name);
                    if (result.ok === "success") {
                        this.applications.push({ schema: String(schemaId), name });
                    }
                }
            }
            this.calls.push([...names]);
            done(result);
        });
    }

    destroy(event: DbPluginEvent, done: PluginEventCallbackResult<never>): void {
        this.destroyedWhileWriting = this.destroyedWhileWriting || this.inFlight > 0;
        this.inner.destroy(event, done);
    }
}
