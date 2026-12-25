import { afterEach, describe, expect, it } from "@jest/globals";
import { DataStore } from "../DataStore";
import { openViews, pause, until } from "./View.test.helpers";

const stores: DataStore[] = [];

const open = (response: "function" | "array" = "function") => {
    const opened = openViews(response);
    stores.push(opened.store);
    return opened;
};

afterEach(() => {
    for (const store of stores.splice(0)) {
        store[Symbol.dispose]();
    }
});

describe("View dispose", () => {
    it.each([
        { response: "function" as const, expected: 1 },
        { response: "array" as const, expected: 2 },
    ])("calls every unsubscribe the derivation returned as a $response", ({ response, expected }) => {
        const { feeds, store } = open(response);

        store.mirror.dispose();

        expect(feeds.mirror.unsubscribes).toBe(expected);
    });

    it("does not hand a snapshot arriving after dispose to the caller", async () => {
        const { plugin, feeds, store } = open();
        const computed: string[] = [];
        store.mirror.compute(result => computed.push(result.ok));
        plugin.holding = true;
        feeds.mirror.emit([{ id: "r", label: "a" }]);
        await until(() => plugin.heldReads === 1);
        store.mirror.dispose();

        feeds.mirror.emit([{ id: "r", label: "b" }]);
        plugin.release();
        await pause();

        expect(computed).toEqual([]);
    });

    it("abandons a reconcile whose read lands after dispose", async () => {
        const { plugin, feeds, store } = open();
        const computed: string[] = [];
        store.mirror.compute(result => computed.push(result.ok));
        plugin.holding = true;
        feeds.mirror.emit([{ id: "r", label: "a" }]);
        await until(() => plugin.heldReads === 1);
        store.mirror.dispose();

        plugin.release();
        await pause();

        expect({ computed, writes: plugin.writes }).toEqual({ computed: [], writes: [] });
    });
});

describe("View reads", () => {
    it("returns frozen rows", async () => {
        const { feeds, store } = open();
        feeds.mirror.emit([{ id: "r", label: "a" }]);
        await pause();

        const [row] = await store.mirror.toArrayAsync();

        expect(Object.isFrozen(row)).toBe(true);
    });

    it("resolves emptying with the rows the view held", async () => {
        const { feeds, store } = open();
        feeds.mirror.emit([{ id: "r", label: "a" }]);
        await pause();

        expect(await store.mirror.emptyAsync()).toEqual([{ id: "r", label: "a" }]);
    });

    it("rejects emptying when the view cannot be read", async () => {
        const { plugin, store } = open();
        plugin.failQueries = true;

        await expect(store.mirror.emptyAsync()).rejects.toThrow("read failed");
    });
});

describe("View compute", () => {
    it("tracks the derived rows as pending additions", async () => {
        const { feeds, store } = open();
        const computed = store.mirror.computeAsync();

        feeds.mirror.emit([{ id: "r", label: "a" }]);
        await computed;

        expect(await store.hasChangesAsync()).toBe(true);
    });

    it("resolves without a value once the rows are tracked", async () => {
        const { feeds, store } = open();
        const computed = store.mirror.computeAsync();

        feeds.mirror.emit([{ id: "r", label: "a" }]);

        expect(await computed).toBeUndefined();
    });

    it("tracks nothing when the view cannot be read", async () => {
        const { plugin, feeds, store } = open();
        plugin.failQueries = true;
        const computed = store.mirror.computeAsync();

        feeds.mirror.emit([{ id: "r", label: "a" }]);
        await computed;

        expect(await store.hasChangesAsync()).toBe(false);
    });

    it("rejects when the derivation throws", async () => {
        const { feeds, store } = open();
        feeds.mirror.throwOnDerive = true;

        await expect(store.mirror.computeAsync()).rejects.toThrow("derive failed");
    });
});
