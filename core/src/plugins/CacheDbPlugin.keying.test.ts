import { describe, expect, it } from "@jest/globals";
import { BulkPersistResult, SchemaCollection } from "../collections";
import { Expression } from "../expressions";
import { PluginEventCallbackPartialResult, PluginEventCallbackResult, PluginEventResult } from "../results";
import { CompiledSchema, s } from "../schema";
import { CacheDbPlugin } from "./CacheDbPlugin";
import { Query, QueryOptionsCollection, QueryOrdering } from "./query";
import { ITranslatedValue, TranslatedArrayValue } from "./translators";
import { DbPluginBulkPersistEvent, DbPluginEvent, DbPluginQueryEvent, IDbPlugin } from "./types";

const products = s.define("cache_keying_products", {
    id: s.string().key(),
    name: s.string(),
}).compile();

type ProductRoot = typeof products extends CompiledSchema<infer T> ? T : never;
type Row = { id: string; name: string };

const schemas = new SchemaCollection();
schemas.set(products.id, products);

class RowsPlugin implements IDbPlugin {
    readonly databaseName = "cache-keying-db";
    queries = 0;

    constructor(private readonly rows: () => readonly object[]) { }

    query<TRoot extends {}, TShape = TRoot>(event: DbPluginQueryEvent<TRoot, TShape>, done: PluginEventCallbackResult<ITranslatedValue<TShape>>): void {
        this.queries++;
        done(PluginEventResult.success(event.id, new TranslatedArrayValue<TShape>(this.rows(), false)));
    }

    bulkPersist(event: DbPluginBulkPersistEvent, done: PluginEventCallbackPartialResult<BulkPersistResult>): void {
        done(PluginEventResult.success(event.id, new BulkPersistResult()));
    }

    destroy(event: DbPluginEvent, done: PluginEventCallbackResult<never>): void {
        done(PluginEventResult.success(event.id));
    }
}

type Build = (options: QueryOptionsCollection<Row>) => void;

const eventFor = (build: Build): DbPluginQueryEvent<ProductRoot, Row> => {
    const options = new QueryOptionsCollection<Row>();
    build(options);

    return { id: "q", operation: new Query(options, products), schemas, source: "test", action: "query", explain: true, executedQueries: [] };
};

const read = (plugin: IDbPlugin, event: DbPluginQueryEvent<ProductRoot, Row>): Promise<Row> =>
    new Promise((resolve, reject) => plugin.query(event, result => {
        if (result.ok === "error") {
            reject(result.error);
            return;
        }
        resolve(result.data.value);
    }));

const queriesFor = async (first: Build, second: Build): Promise<number> => {
    const inner = new RowsPlugin(() => [{ id: "a", name: "A" }]);
    const cache = new CacheDbPlugin(inner);

    await read(cache, eventFor(first));
    await read(cache, eventFor(second));

    return inner.queries;
};

const byName = (row: Row) => row.name === "A";
const field = { sourceName: "name", destinationName: "name", isRename: false, getter: () => { throw new Error("not read"); } };

const filterWith = (params: {}): Build => options => options.add("filter", { filter: byName, expression: Expression.NOT_PARSABLE, params });
const sortWith = (propertyName: string, isDirectProperty: boolean): Build => options =>
    options.add("sort", { selector: row => row.name, direction: QueryOrdering.Ascending, propertyName, isDirectProperty });
const nearestWith = (vector: number[], isDirectProperty: boolean): Build => options =>
    options.add("nearest", { selector: row => row.name, propertyName: "name", isDirectProperty, vector, count: 3 });

describe("CacheDbPlugin keying", () => {

    it.each<[string, Build, Build, number]>([
        ["filters with different params", filterWith({ min: 1 }), filterWith({ min: 2 }), 2],
        ["takes of different sizes", options => options.add("take", 1), options => options.add("take", 2), 2],
        ["sorts on different properties", sortWith("id", true), sortWith("name", true), 2],
        ["sorts that differ only in what the key ignores", sortWith("name", true), sortWith("name", false), 1],
        ["nearest searches with digits regrouped", nearestWith([1, 23], true), nearestWith([12, 3], true), 2],
        ["nearest searches with different vectors", nearestWith([1, 2], true), nearestWith([1, 3], true), 2],
        ["nearest searches that differ only in what the key ignores", nearestWith([1, 2], true), nearestWith([1, 2], false), 1],
        ["maps with different selectors", options => options.add("map", { selector: row => row.id, fields: [] }), options => options.add("map", { selector: row => row.name, fields: [] }), 2],
        ["groups with different selectors", options => options.add("group", { selector: row => row.id, key: field, fields: [] }), options => options.add("group", { selector: row => row.name, key: field, fields: [] }), 2],
        [
            "option lists whose descriptions run together",
            options => { sortWith("a", true)(options); options.add("sort", { selector: row => row.name, direction: QueryOrdering.Descending, propertyName: "b" }); },
            options => options.add("sort", { selector: row => row.name, direction: QueryOrdering.Descending, propertyName: "a|ascsort:b" }),
            2
        ],
    ])("asks the inner plugin the expected number of times for %s", async (_, first, second, expected) => {
        expect(await queriesFor(first, second)).toBe(expected);
    });

    it("reports a hit as a query that did not run", async () => {
        const cache = new CacheDbPlugin(new RowsPlugin(() => []));
        const hit = eventFor(() => undefined);

        await read(cache, eventFor(() => undefined));
        await read(cache, hit);

        expect(hit.executedQueries).toStrictEqual([{ text: "", note: "cache hit: no query ran" }]);
    });

    it("does not cache a result that cannot be cloned", async () => {
        const inner = new RowsPlugin(() => [{ id: "a", name: "A", compute: () => 1 }]);
        const cache = new CacheDbPlugin(inner);

        await read(cache, eventFor(() => undefined));
        await read(cache, eventFor(() => undefined));

        expect(inner.queries).toBe(2);
    });
});

const readRows = <T,>(plugin: IDbPlugin): Promise<T[]> =>
    new Promise((resolve, reject) => plugin.query({
        id: "q",
        operation: new Query(new QueryOptionsCollection<T[]>(), products),
        schemas,
        source: "test",
        action: "query",
        explain: false,
        executedQueries: [],
    }, result => {
        if (result.ok === "error") {
            reject(result.error);
            return;
        }
        resolve(result.data.value);
    }));

const hitFor = async <T extends object>(rows: T[]): Promise<T[]> => {
    const cache = new CacheDbPlugin(new RowsPlugin(() => rows));

    await readRows<T>(cache);

    return readRows<T>(cache);
};

describe("CacheDbPlugin hits", () => {

    it("returns a date on a row as a Date", async () => {
        const [hit] = await hitFor([{ id: "a", at: new Date(5) }]);

        expect(hit?.at).toBeInstanceOf(Date);
    });

    it("returns dates inside an array as Dates", async () => {
        const [hit] = await hitFor([{ id: "a", at: [new Date(5), new Date(6)] }]);

        expect(hit?.at.map(date => date instanceof Date)).toEqual([true, true]);
    });

    it("keeps the value of a revived date", async () => {
        const [hit] = await hitFor([{ id: "a", at: new Date(5) }]);

        expect(hit?.at.getTime()).toBe(5);
    });

    it("returns null and primitive values unchanged", async () => {
        const hit = await hitFor([{ id: "a", missing: null, count: 2, flag: true }]);

        expect(hit).toEqual([{ id: "a", missing: null, count: 2, flag: true }]);
    });
});
