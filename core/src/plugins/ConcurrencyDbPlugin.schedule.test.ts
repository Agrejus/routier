import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { BulkPersistChanges, SchemaCollection } from "../collections";
import { OptimisticConcurrencyError } from "../errors";
import { CompiledSchema, s } from "../schema";
import { ConcurrencyDbPlugin } from "./ConcurrencyDbPlugin";
import { Query, QueryOptionsCollection } from "./query";
import { ScheduledPlugin, SharedMemoryPlugin } from "./scheduledPlugin.test.helpers";
import { IDbPlugin } from "./types";

const accounts = s.define("concurrency_schedule_accounts", {
    id: s.string().key(),
    balance: s.number(),
}).compile();

type AccountRoot = typeof accounts extends CompiledSchema<infer T> ? T : never;
type Account = { id: string; balance: number };
type Saved = "saved" | "conflict" | "failed";

const schemas = new SchemaCollection();
schemas.set(accounts.id, accounts);

const readBalance = (plugin: IDbPlugin): Promise<number | null> =>
    new Promise((resolve, reject) => plugin.query({
        id: "read",
        operation: new Query(new QueryOptionsCollection<Account[]>(), accounts),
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
        resolve(result.data.value.find(row => row.id === "a")?.balance ?? null);
    }));

const persist = (plugin: IDbPlugin, build: (operation: BulkPersistChanges) => void): Promise<Saved> => {
    const operation = new BulkPersistChanges();
    build(operation);
    return new Promise(resolve => plugin.bulkPersist({ id: "save", operation, schemas, source: "test", action: "persist" }, result => {
        if (result.ok === "success") {
            resolve("saved");
            return;
        }
        resolve(OptimisticConcurrencyError.is(result.error) ? "conflict" : "failed");
    }));
};

const add = (plugin: IDbPlugin, balance: number): Promise<Saved> =>
    persist(plugin, operation => operation.resolve<AccountRoot>(accounts.id).adds.push({ id: "a", balance }));

const update = (plugin: IDbPlugin, balance: number): Promise<Saved> =>
    persist(plugin, operation => operation.resolve<AccountRoot>(accounts.id).updates.push({
        entity: { id: "a", balance },
        changeType: "markedDirty",
        delta: { balance },
    }));

const remove = (plugin: IDbPlugin): Promise<Saved> =>
    persist(plugin, operation => operation.resolve<AccountRoot>(accounts.id).removes.push({ id: "a", balance: 0 }));

const incrementUntilSaved = async (plugin: IDbPlugin): Promise<number> => {
    let attempts = 0;
    let saved: Saved = "conflict";
    while (saved === "conflict") {
        attempts++;
        saved = await update(plugin, ((await readBalance(plugin)) ?? 0) + 1);
    }
    return saved === "saved" ? attempts : -1;
};

const seeded = async (): Promise<SharedMemoryPlugin> => {
    const memory = new SharedMemoryPlugin();
    await add(new ConcurrencyDbPlugin(memory), 0);
    return memory;
};

describe("ConcurrencyDbPlugin under scheduled interleavings", () => {

    it("loses no increment when two writers race and retry from a fresh read", async () => {
        await fc.assert(fc.asyncProperty(fc.scheduler(), fc.integer({ min: 1, max: 3 }), fc.integer({ min: 1, max: 3 }), async (scheduler, first, second) => {
            const memory = await seeded();
            const writers = [first, second].map(count => ({ count, plugin: new ConcurrencyDbPlugin(new ScheduledPlugin(memory, scheduler)) }));
            const runs = writers.map(async ({ count, plugin }) => {
                const attempts: number[] = [];
                for (let i = 0; i < count; i++) {
                    attempts.push(await incrementUntilSaved(plugin));
                }
                return attempts;
            });

            const attempts = (await scheduler.waitFor(Promise.all(runs))).flat();

            expect(attempts.every(count => count > 0)).toBe(true);
            expect(memory.storedRows(accounts)).toEqual([{ id: "a", balance: first + second, __version: 1 + first + second }]);
        }));
    });

    it("rejects the second of two writes computed from the same read", async () => {
        const memory = await seeded();
        const [writerA, writerB] = [new ConcurrencyDbPlugin(memory), new ConcurrencyDbPlugin(memory)];
        await readBalance(writerA);
        await readBalance(writerB);

        expect(await update(writerA, 1)).toBe("saved");
        expect(await update(writerB, 1)).toBe("conflict");
    });

    it.failing("rejects a write computed from a row another store removed and added again (defect #74)", async () => {
        const memory = await seeded();
        const [writerA, writerB] = [new ConcurrencyDbPlugin(memory), new ConcurrencyDbPlugin(memory)];
        await readBalance(writerA);
        await readBalance(writerB);
        await remove(writerB);
        await add(writerB, 50);

        expect(await update(writerA, 1)).toBe("conflict");
    });

    it.failing("rejects a checked write to a row another store removed instead of adding it back (defect #75)", async () => {
        const memory = await seeded();
        const [writerA, writerB] = [new ConcurrencyDbPlugin(memory), new ConcurrencyDbPlugin(memory)];
        await readBalance(writerA);
        await readBalance(writerB);
        await remove(writerB);

        expect(await update(writerA, 1)).toBe("conflict");
    });

    it.failing("rejects a stale write after another store's unchecked retry wrote version 1 again (defect #74)", async () => {
        const memory = await seeded();
        const [writerA, writerB, writerC] = [new ConcurrencyDbPlugin(memory), new ConcurrencyDbPlugin(memory), new ConcurrencyDbPlugin(memory)];
        await Promise.all([readBalance(writerA), readBalance(writerB), readBalance(writerC)]);
        await update(writerA, 1);
        await update(writerB, 2);
        await update(writerB, 2);

        expect(await update(writerC, 3)).toBe("conflict");
    });
});
