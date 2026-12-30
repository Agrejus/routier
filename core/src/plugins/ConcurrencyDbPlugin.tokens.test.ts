import { describe, expect, it } from "@jest/globals";
import { BulkPersistChanges, BulkPersistResult, SchemaCollection } from "../collections";
import { OptimisticConcurrencyError } from "../errors";
import { PluginEventCallbackPartialResult } from "../results";
import { CompiledSchema, EtagValue, s } from "../schema";
import { ConcurrencyDbPlugin } from "./ConcurrencyDbPlugin";
import { Query, QueryOptionsCollection } from "./query";
import { SharedMemoryPlugin } from "./scheduledPlugin.test.helpers";
import { DbPluginBulkPersistEvent, IDbPlugin } from "./types";

const accounts = s.define("concurrency_token_accounts", {
    id: s.string().key(),
    balance: s.number(),
}).compile();

type AccountRoot = typeof accounts extends CompiledSchema<infer T> ? T : never;
type Account = { id: string; balance: number };
type Saved = "saved" | "conflict" | "failed";
type SeenUpdate = { readonly delta: object; readonly concurrency: { column: string; expected: EtagValue } | undefined };

const TOKEN = /^[A-Za-z0-9_-]{21}$/;

const schemas = new SchemaCollection();
schemas.set(accounts.id, accounts);

class RecordingMemoryPlugin extends SharedMemoryPlugin {
    readonly updates: SeenUpdate[] = [];

    seedLegacyRow(row: { id: string; balance: number; __version: number }): void {
        this.resolveCollection(accounts).add(row);
    }

    tokenOf(id: string): EtagValue | undefined {
        const row = this.resolveCollection(accounts).getByIds([id]);
        const token = row?.[ConcurrencyDbPlugin.VERSION_COLUMN];

        return typeof token === "string" || typeof token === "number" ? token : undefined;
    }

    bulkPersist(event: DbPluginBulkPersistEvent, done: PluginEventCallbackPartialResult<BulkPersistResult>): void {
        for (const [, changes] of event.operation) {
            for (const update of changes.updates) {
                this.updates.push({ delta: { ...update.delta }, concurrency: update.concurrency });
            }
        }

        super.bulkPersist(event, done);
    }
}

const read = (plugin: IDbPlugin): Promise<void> =>
    new Promise((resolve, reject) => plugin.query({
        id: "read",
        operation: new Query(new QueryOptionsCollection<Account[]>(), accounts),
        schemas,
        source: "test",
        action: "query",
        explain: false,
        executedQueries: [],
    }, result => (result.ok === "error" ? reject(result.error) : resolve())));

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

const add = (plugin: IDbPlugin, id: string): Promise<Saved> =>
    persist(plugin, operation => operation.resolve<AccountRoot>(accounts.id).adds.push({ id, balance: 0 }));

const update = (plugin: IDbPlugin, balance: number, delta: Partial<Account> = { balance }): Promise<Saved> =>
    persist(plugin, operation => operation.resolve<AccountRoot>(accounts.id).updates.push({
        entity: { id: "a", balance },
        changeType: "markedDirty",
        delta,
    }));

describe("ConcurrencyDbPlugin version tokens (defect #81)", () => {

    it("writes a 21-character URL-safe token on add", async () => {
        const memory = new RecordingMemoryPlugin();

        await add(new ConcurrencyDbPlugin(memory), "a");

        expect(memory.tokenOf("a")).toMatch(TOKEN);
    });

    it("gives two added rows different tokens", async () => {
        const memory = new RecordingMemoryPlugin();
        const writer = new ConcurrencyDbPlugin(memory);

        await add(writer, "a");
        await add(writer, "b");

        expect(memory.tokenOf("a")).not.toEqual(memory.tokenOf("b"));
    });

    it("replaces the token with a new one on every checked update", async () => {
        const memory = new RecordingMemoryPlugin();
        const writer = new ConcurrencyDbPlugin(memory);
        await add(writer, "a");
        const tokens = [memory.tokenOf("a")];

        for (const balance of [1, 2, 3]) {
            expect(await update(writer, balance)).toBe("saved");
            tokens.push(memory.tokenOf("a"));
        }

        expect(new Set(tokens).size).toBe(4);
        expect(tokens.every(token => typeof token === "string" && TOKEN.test(token))).toBe(true);
    });

    it("checks an update against the token it last saw and puts the new token in the delta", async () => {
        const memory = new RecordingMemoryPlugin();
        const writer = new ConcurrencyDbPlugin(memory);
        await add(writer, "a");
        const added = memory.tokenOf("a");

        await update(writer, 1);

        expect(memory.updates).toEqual([{
            delta: { balance: 1, __version: memory.tokenOf("a") },
            concurrency: { column: ConcurrencyDbPlugin.VERSION_COLUMN, expected: added },
        }]);
    });

    it("leaves an empty delta empty so the whole entity is still written", async () => {
        const memory = new RecordingMemoryPlugin();
        const writer = new ConcurrencyDbPlugin(memory);
        await add(writer, "a");

        expect(await update(writer, 1, {})).toBe("saved");

        expect(memory.updates[0]?.delta).toEqual({});
        expect(memory.tokenOf("a")).toMatch(TOKEN);
    });

    it("writes a fresh token without a check for a row this store never read", async () => {
        const memory = new RecordingMemoryPlugin();
        await add(new ConcurrencyDbPlugin(memory), "a");
        const before = memory.tokenOf("a");

        expect(await update(new ConcurrencyDbPlugin(memory), 1)).toBe("saved");

        expect(memory.updates[0]?.concurrency).toBeUndefined();
        expect(memory.tokenOf("a")).toMatch(TOKEN);
        expect(memory.tokenOf("a")).not.toEqual(before);
    });

    it("accepts a checked update to a row that still holds a numeric version from an earlier release", async () => {
        const memory = new RecordingMemoryPlugin();
        memory.seedLegacyRow({ id: "a", balance: 0, __version: 3 });
        const writer = new ConcurrencyDbPlugin(memory);
        await read(writer);

        expect(await update(writer, 1)).toBe("saved");

        expect(memory.updates[0]?.concurrency).toEqual({ column: ConcurrencyDbPlugin.VERSION_COLUMN, expected: 3 });
        expect(memory.tokenOf("a")).toMatch(TOKEN);
    });

    it("refuses a stale update to a row that held a numeric version from an earlier release", async () => {
        const memory = new RecordingMemoryPlugin();
        memory.seedLegacyRow({ id: "a", balance: 0, __version: 3 });
        const [winner, stale] = [new ConcurrencyDbPlugin(memory), new ConcurrencyDbPlugin(memory)];
        await read(winner);
        await read(stale);

        expect(await update(winner, 1)).toBe("saved");
        expect(await update(stale, 2)).toBe("conflict");
    });

    it("keeps checking with string tokens after a numeric version was replaced", async () => {
        const memory = new RecordingMemoryPlugin();
        memory.seedLegacyRow({ id: "a", balance: 0, __version: 3 });
        const writer = new ConcurrencyDbPlugin(memory);
        await read(writer);
        await update(writer, 1);
        const replaced = memory.tokenOf("a");

        expect(await update(writer, 2)).toBe("saved");

        expect(memory.updates[1]?.concurrency).toEqual({ column: ConcurrencyDbPlugin.VERSION_COLUMN, expected: replaced });
    });
});
