import { describe, expect, it } from "@jest/globals";
import { toExpression } from "../expressions";
import { InferType, s } from "../schema";
import { QueryOptionsCollection } from "./query/QueryOptionsCollection";
import { QueryOrdering } from "./query/types";
import { errorOf, runQuery, schemasOf, ScriptedPlugin } from "./EphemeralDataPlugin.test.helpers";

const items = s.define("ephemeral_query_items", {
    id: s.string().key(),
    name: s.string(),
    value: s.number(),
}).compile();

type Item = InferType<typeof items>;

const pairs = s.define("ephemeral_query_pairs", {
    a: s.string().key(),
    b: s.string().key(),
    label: s.string(),
}).compile();

const renamed = s.define("ephemeral_query_renamed", {
    id: s.string().key(),
    name: s.string().from("n"),
}).compile();

const allRenamed = s.define("ephemeral_query_all_renamed", {
    id: s.string().key().from("i"),
    name: s.string().from("n"),
}).compile();

const schemas = schemasOf(items, pairs, renamed, allRenamed);

const seeded = (): ScriptedPlugin => {
    const plugin = new ScriptedPlugin();
    const collection = plugin.collectionOf(items);
    collection.add({ id: "a", name: "A", value: 1 });
    collection.add({ id: "b", name: "B", value: 10 });
    collection.add({ id: "c", name: "C", value: 20 });
    return plugin;
};

const watching = (seen: string[], predicate: (row: Item) => boolean) => (row: Item) => {
    seen.push(row.id);
    return predicate(row);
};

describe("EphemeralDataPlugin key lookup", () => {

    it("reads only the record whose key a filter pins", async () => {
        const seen: string[] = [];
        await runQuery(seeded(), items, schemas, options => options.add("filter", {
            filter: watching(seen, row => row.id === "b"),
            expression: toExpression(items, (x: Item) => x.id === "b"),
        }));

        expect([...new Set(seen)]).toEqual(["b"]);
    });

    it("reads nothing when the pinned key is absent", async () => {
        const seen: string[] = [];
        await runQuery(seeded(), items, schemas, options => options.add("filter", {
            filter: watching(seen, row => row.id === "zz"),
            expression: toExpression(items, (x: Item) => x.id === "zz"),
        }));

        expect(seen).toHaveLength(0);
    });

    it.each<[string, (x: Item) => boolean, string[]]>([
        ["a range over the key", x => x.id > "b", ["c"]],
        ["a method call on the key", x => x.id.toLowerCase() === "b", ["b"]],
    ])("answers %s by scanning", async (_, predicate, expected) => {
        const { result } = await runQuery(seeded(), items, schemas, options => options.add("filter", {
            filter: predicate,
            expression: toExpression(items, predicate),
        }));

        expect(result.ok === "success" ? result.data.value : null).toEqual(expected.map(id => expect.objectContaining({ id })));
    });

    it("scans a composite key rather than looking up one part of it", async () => {
        const plugin = new ScriptedPlugin();
        const collection = plugin.collectionOf(pairs);
        collection.add({ a: "1", b: "x", label: "1x" });
        collection.add({ a: "1", b: "y", label: "1y" });
        collection.add({ a: "2", b: "x", label: "2x" });

        const byA = (x: InferType<typeof pairs>) => x.a === "1";
        const { result } = await runQuery(plugin, pairs, schemas, options => options.add("filter", { filter: byA, expression: toExpression(pairs, byA) }));

        expect(result.ok === "success" ? result.data.value : null).toEqual([
            { a: "1", b: "x", label: "1x" },
            { a: "1", b: "y", label: "1y" },
        ]);
    });
});

describe("EphemeralDataPlugin leading filters", () => {

    const aboveFive = (x: Item) => x.value > 5;
    const notes = async (build: (options: QueryOptionsCollection<Item>) => void) => (await runQuery(seeded(), items, schemas, build)).executed.map(query => query.note);

    it("counts only the records a leading filter keeps", async () => {
        expect(await notes(options => options.add("filter", { filter: aboveFive, expression: toExpression(items, aboveFive) }))).toEqual(["returned 2 in-memory records"]);
    });

    it("applies a leading filter with its params", async () => {
        const minimum = {};
        const aboveFiveGivenMinimum = ([row, params]: [Item, {}]) => params === minimum && row.value > 5;

        expect(await notes(options => options.add("filter", { filter: aboveFiveGivenMinimum, expression: toExpression(items, aboveFive), params: minimum }))).toEqual(["returned 2 in-memory records"]);
    });

    it("does not prefilter a filter that follows a sort", async () => {
        expect(await notes(options => {
            options.add("sort", { selector: row => row.name, direction: QueryOrdering.Ascending, propertyName: "name" });
            options.add("filter", { filter: aboveFive, expression: toExpression(items, aboveFive) });
        })).toEqual(["returned 3 in-memory records"]);
    });

    it("does not prefilter a filter the plugin reported", async () => {
        expect(await notes(options => {
            options.add("filter", { filter: aboveFive, expression: toExpression(items, aboveFive) });
            options.reportMissingCapability(options.get("filter")[0]);
        })).toEqual(["returned 3 in-memory records"]);
    });

    it("fails the query when a filter throws", async () => {
        const { result } = await runQuery(seeded(), items, schemas, options => options.add("filter", {
            filter: () => { throw new Error("filter threw"); },
            expression: toExpression(items, aboveFive),
        }));

        expect(errorOf(result)).toEqual(new Error("filter threw"));
    });

    it("fails the query when translating the rows throws", async () => {
        let calls = 0;
        const plugin = new ScriptedPlugin();
        plugin.collectionOf(items).add({ id: "a", name: "A", value: 1 });

        const { result } = await runQuery(plugin, items, schemas, options => options.add("filter", {
            filter: () => {
                calls++;
                if (calls > 1) {
                    throw new Error("second pass threw");
                }
                return true;
            },
            expression: toExpression(items, aboveFive),
        }));

        expect(errorOf(result)).toEqual(new Error("second pass threw"));
    });

    it("fails the query when the collection cannot be read", async () => {
        const plugin = new ScriptedPlugin(new Map([[items.id, { readable: false, saving: "succeed" }]]));
        const { result } = await runQuery(plugin, items, schemas, () => undefined);

        expect(errorOf(result)).toEqual(new Error("unreadable"));
    });
});

describe("EphemeralDataPlugin record copies", () => {

    it("drops a stored column the schema does not declare", async () => {
        const plugin = new ScriptedPlugin();
        plugin.collectionOf(items).add({ id: "a", name: "A", value: 1, extra: "x" });

        const { result } = await runQuery(plugin, items, schemas, () => undefined);

        expect(result.ok === "success" ? result.data.value : null).toStrictEqual([{ id: "a", name: "A", value: 1 }]);
    });

    it("copies a record whose every column is renamed", async () => {
        const plugin = new ScriptedPlugin();
        plugin.collectionOf(allRenamed).add({ id: "a", i: "a", n: "A" });

        const { result } = await runQuery(plugin, allRenamed, schemas, () => undefined);

        expect(result.ok === "success" ? result.data.value : null).toEqual([expect.objectContaining({ i: "a", n: "A" })]);
    });

    it("copies a renamed schema by its in-memory names when it holds entities", async () => {
        const plugin = new ScriptedPlugin(new Map(), false);
        plugin.collectionOf(renamed).add({ id: "a", name: "A" });

        const { result } = await runQuery(plugin, renamed, schemas, () => undefined);

        expect(result.ok === "success" ? result.data.value : null).toStrictEqual([{ id: "a", name: "A" }]);
    });
});

describe("EphemeralDataPlugin renamed properties", () => {

    const byName = (x: InferType<typeof renamed>) => x.name === "A";

    it.each<[string, boolean, string]>([
        ["reports", true, "missing-capability"],
        ["keeps", false, "executed"],
    ])("%s a filter on a renamed property when holding storage shape is %s", async (_, storageShape, reason) => {
        const plugin = new ScriptedPlugin(new Map(), storageShape);
        const { options } = await runQuery(plugin, renamed, schemas, built => built.add("filter", { filter: byName, expression: toExpression(renamed, byName) }));

        expect(options.get("filter").map(item => item.option.reason)).toEqual([reason]);
    });
});
