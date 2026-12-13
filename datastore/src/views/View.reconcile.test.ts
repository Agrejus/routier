import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { SubscriptionChanges } from "@routier/core/schema";
import { logger } from "@routier/core/utilities";
import { DataStore } from "../DataStore";
import { MirrorRow, RecordingPlugin, mirrorSchema, openViews, pause, until } from "./View.test.helpers";

const stores: DataStore[] = [];

const open = () => {
    const opened = openViews();
    stores.push(opened.store);
    return opened;
};

afterEach(() => {
    jest.restoreAllMocks();
    for (const store of stores.splice(0)) {
        store[Symbol.dispose]();
    }
});

const settled = async (plugin: RecordingPlugin, writes: number): Promise<void> => {
    await until(() => plugin.writes.length >= writes);
    await pause();
};

const listen = (plugin: RecordingPlugin): SubscriptionChanges<MirrorRow>[] => {
    const messages: SubscriptionChanges<MirrorRow>[] = [];
    const subscription = mirrorSchema.createSubscription(undefined, plugin.databaseName);
    subscription.onMessage(changes => messages.push(changes));
    return messages;
};

describe("View reconciliation writes", () => {
    it("persists a new derived row as an add from the view", async () => {
        const { plugin, feeds } = open();

        feeds.mirror.emit([{ id: "r", label: "a" }]);
        await settled(plugin, 1);

        expect(plugin.writes).toEqual([{ schema: String(mirrorSchema.id), source: "View", action: "persist", adds: ["a"], updates: [], removes: [] }]);
    });

    it("persists a changed row as an update marked dirty", async () => {
        const { plugin, feeds } = open();
        feeds.mirror.emit([{ id: "r", label: "a" }]);
        await settled(plugin, 1);

        feeds.mirror.emit([{ id: "r", label: "b" }]);
        await settled(plugin, 2);

        expect(plugin.writes[1]).toEqual(expect.objectContaining({ adds: [], updates: [{ label: "b", changeType: "markedDirty" }], removes: [] }));
    });

    it("writes nothing when the derived rows already match the view", async () => {
        const { plugin, feeds } = open();
        feeds.mirror.emit([{ id: "r", label: "a" }]);
        await settled(plugin, 1);

        feeds.mirror.emit([{ id: "r", label: "a" }]);
        await pause();

        expect(plugin.writes).toHaveLength(1);
    });

    it("removes a mirrored row the derivation stopped producing", async () => {
        const { plugin, feeds, store } = open();
        feeds.mirror.emit([{ id: "r", label: "a" }]);
        await settled(plugin, 1);

        feeds.mirror.emit([]);
        await settled(plugin, 2);

        expect(await store.mirror.toArrayAsync()).toEqual([]);
    });

    it("reconciles only the latest of the mirror snapshots queued behind a read", async () => {
        const { plugin, feeds } = open();
        plugin.holding = true;
        feeds.mirror.emit([{ id: "r", label: "a" }]);
        await until(() => plugin.heldReads === 1);
        feeds.mirror.emit([{ id: "r", label: "b" }]);
        feeds.mirror.emit([{ id: "r", label: "c" }]);

        plugin.release();
        await settled(plugin, 2);

        expect(plugin.writes.map(write => [...write.adds, ...write.updates.map(update => update.label)])).toEqual([["a"], ["c"]]);
    });

    it("reconciles every history snapshot queued behind a read", async () => {
        const { plugin, feeds } = open();
        plugin.holding = true;
        feeds.history.emit([{ label: "a" }]);
        await until(() => plugin.heldReads === 1);
        feeds.history.emit([{ label: "b" }]);
        feeds.history.emit([{ label: "c" }]);

        plugin.release();
        await settled(plugin, 3);

        expect(plugin.writes.map(write => write.adds)).toEqual([["a"], ["b"], ["c"]]);
    });

    it("keeps the superseded row when only part of the key is computed", async () => {
        const { plugin, feeds, store } = open();
        feeds.mixed.emit([{ tenant: "t", label: "a" }]);
        await settled(plugin, 1);

        feeds.mixed.emit([{ tenant: "t", label: "b" }]);
        await settled(plugin, 2);

        expect((await store.mixed.toArrayAsync()).map(row => row.label).sort()).toEqual(["a", "b"]);
    });

    it("logs a failed write", async () => {
        const errors = jest.spyOn(logger, "error").mockImplementation(() => undefined);
        const { plugin, feeds } = open();
        plugin.failPersists = 1;

        feeds.mirror.emit([{ id: "r", label: "a" }]);
        await settled(plugin, 1);

        expect(errors).toHaveBeenCalledWith("Failed to update view", expect.any(Error));
    });

    it("still writes the next snapshot after a failed write", async () => {
        jest.spyOn(logger, "error").mockImplementation(() => undefined);
        const { plugin, feeds, store } = open();
        plugin.failPersists = 1;
        feeds.mirror.emit([{ id: "r", label: "a" }]);
        await settled(plugin, 1);

        feeds.mirror.emit([{ id: "r", label: "b" }]);
        await settled(plugin, 2);

        expect((await store.mirror.toArrayAsync()).map(row => row.label)).toEqual(["b"]);
    });

    it("writes nothing when the view cannot be read", async () => {
        const { plugin, feeds } = open();
        plugin.failQueries = true;

        feeds.mirror.emit([{ id: "r", label: "a" }]);
        await pause();

        expect(plugin.writes).toEqual([]);
    });
});

describe("View change notifications", () => {
    it.each([
        { name: "an add", before: [], after: [{ id: "r", label: "a" }], expected: { adds: 1, updates: 0, removals: 0 } },
        { name: "an update", before: [{ id: "r", label: "a" }], after: [{ id: "r", label: "b" }], expected: { adds: 0, updates: 1, removals: 0 } },
        { name: "a removal", before: [{ id: "r", label: "a" }], after: [], expected: { adds: 0, updates: 0, removals: 1 } },
    ])("announces $name", async ({ before, after, expected }) => {
        const { plugin, feeds } = open();
        feeds.mirror.emit(before);
        await pause();
        const messages = listen(plugin);

        feeds.mirror.emit(after);
        await until(() => messages.length > 0);

        expect(messages.map(message => ({ adds: message.adds.length, updates: message.updates.length, removals: message.removals.length, unknown: message.unknown.length }))).toEqual([{ ...expected, unknown: 0 }]);
    });

    it("stays silent when the write resolves no changes", async () => {
        const { plugin, feeds } = open();
        plugin.emptyResults = true;
        const messages = listen(plugin);

        feeds.mirror.emit([{ id: "r", label: "a" }]);
        await settled(plugin, 1);

        expect(messages).toEqual([]);
    });
});
