import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { BulkPersistChanges, SchemaCollection } from "../collections";
import { CompiledSchema, s } from "../schema";
import { CacheDbPlugin } from "./CacheDbPlugin";
import { Query, QueryOptionsCollection } from "./query";
import { ScheduledPlugin, SharedMemoryPlugin } from "./scheduledPlugin.test.helpers";
import { PluginEventResult } from "../results";
import { IDbPlugin } from "./types";

const products = s.define("cache_schedule_products", {
    id: s.string().key(),
    name: s.string(),
}).compile();

type ProductRoot = typeof products extends CompiledSchema<infer T> ? T : never;
type ProductRow = { id: string; name: string };

const orders = s.define("cache_schedule_orders", {
    id: s.string().key(),
    total: s.number(),
}).compile();

type OrderRoot = typeof orders extends CompiledSchema<infer T> ? T : never;

const schemas = new SchemaCollection();
schemas.set(products.id, products);
schemas.set(orders.id, orders);

const optionsTaking = (take: number | null): QueryOptionsCollection<ProductRow[]> => {
    const options = new QueryOptionsCollection<ProductRow[]>();
    if (take !== null) {
        options.add("take", take);
    }
    return options;
};

const readNames = (plugin: IDbPlugin, id: string, take: number | null = null): Promise<string[]> =>
    new Promise((resolve, reject) => plugin.query({
        id,
        operation: new Query(optionsTaking(take), products),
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
        resolve(result.data.value.map(row => row.name));
    }));

const persist = (plugin: IDbPlugin, id: string, build: (operation: BulkPersistChanges) => void): Promise<string> => {
    const operation = new BulkPersistChanges();
    build(operation);
    return new Promise(resolve => plugin.bulkPersist({ id, operation, schemas, source: "test", action: "persist" }, result => resolve(result.ok)));
};

const seed = (plugin: IDbPlugin): Promise<string> =>
    persist(plugin, "seed", operation => operation.resolve<ProductRoot>(products.id).adds.push({ id: "a", name: "v0" }));

const rename = (plugin: IDbPlugin, id: string, name: string): Promise<string> =>
    persist(plugin, id, operation => operation.resolve<ProductRoot>(products.id).updates.push({
        entity: { id: "a", name },
        changeType: "markedDirty",
        delta: { name },
    }));

const addOrder = (plugin: IDbPlugin): Promise<string> =>
    persist(plugin, "order", operation => operation.resolve<OrderRoot>(orders.id).adds.push({ id: "o", total: 1 }));

const startCache = async (scheduler: fc.Scheduler): Promise<{ inner: SharedMemoryPlugin; cache: CacheDbPlugin }> => {
    const inner = new SharedMemoryPlugin();
    await seed(inner);
    return { inner, cache: new CacheDbPlugin(new ScheduledPlugin(inner, scheduler)) };
};

describe("CacheDbPlugin under scheduled interleavings", () => {

    it("does not cache rows a read fetched before a write that finished first", async () => {
        const scheduler = fc.schedulerFor([1, 2, 4, 3, 5, 6]);
        const { cache } = await startCache(scheduler);

        const stale = readNames(cache, "read");
        const written = rename(cache, "write", "v1");

        expect(await scheduler.waitFor(Promise.all([stale, written]))).toEqual([["v0"], "success"]);
        expect(await scheduler.waitFor(readNames(cache, "after"))).toEqual(["v1"]);
    });

    it("caches a read that overlapped a write to another schema", async () => {
        const scheduler = fc.schedulerFor([1, 2, 4, 3]);
        const { cache } = await startCache(scheduler);

        await scheduler.waitFor(Promise.all([readNames(cache, "read"), addOrder(cache)]));
        const hit = readNames(cache, "hit");

        expect(scheduler.count()).toBe(0);
        expect(await hit).toEqual(["v0"]);
    });

    it("drops every cached query of the schema a write touched", async () => {
        const scheduler = fc.schedulerFor(Array.from({ length: 10 }, (_, index) => index + 1));
        const { cache } = await startCache(scheduler);
        await scheduler.waitFor(Promise.all([readNames(cache, "all"), readNames(cache, "first", 1)]));
        await scheduler.waitFor(rename(cache, "write", "v1"));

        const reads = [readNames(cache, "all again"), readNames(cache, "first again", 1)];

        expect(scheduler.count()).toBe(2);
        expect(await scheduler.waitFor(Promise.all(reads))).toEqual([["v1"], ["v1"]]);
    });

    it("does not cache a failed read", async () => {
        let queries = 0;
        const failing: IDbPlugin = {
            databaseName: "failing",
            query: (event, done) => {
                queries++;
                done(PluginEventResult.error(event.id, new Error("down")));
            },
            bulkPersist: (event, done) => done(PluginEventResult.error(event.id, new Error("down"))),
            destroy: (event, done) => done(PluginEventResult.success(event.id)),
        };
        const cache = new CacheDbPlugin(failing);

        await expect(readNames(cache, "first")).rejects.toThrow("down");
        await expect(readNames(cache, "second")).rejects.toThrow("down");
        expect(queries).toBe(2);
    });

    it("serves the last write once every read and write has finished", async () => {
        await fc.assert(fc.asyncProperty(fc.scheduler(), fc.integer({ min: 1, max: 3 }), fc.integer({ min: 1, max: 2 }), async (scheduler, reads, writes) => {
            const { inner, cache } = await startCache(scheduler);

            const pending = [
                ...Array.from({ length: reads }, (_, index) => readNames(cache, `read-${index}`)),
                ...Array.from({ length: writes }, (_, index) => rename(cache, `write-${index}`, `v${index + 1}`)),
            ];
            await scheduler.waitFor(Promise.all(pending));

            expect(await scheduler.waitFor(readNames(cache, "after"))).toEqual(await readNames(inner, "stored"));
        }));
    });
});
