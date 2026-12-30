import { describe, expect, it } from "@jest/globals";
import { BulkPersistChanges } from "../collections";
import { CompiledSchema, s } from "../schema";
import { CollectionScript, errorOf, runPersist, schemasOf, ScriptedPlugin, SaveBehaviour } from "./EphemeralDataPlugin.test.helpers";

const first = s.define("ephemeral_persist_first", {
    id: s.string().key(),
    name: s.string(),
}).compile();

const second = s.define("ephemeral_persist_second", {
    id: s.string().key(),
    name: s.string(),
}).compile();

type Root = typeof first extends CompiledSchema<infer T> ? T : never;

const schemas = schemasOf(first, second);

const scripted = (secondSaving: SaveBehaviour): ScriptedPlugin => {
    const succeeding: CollectionScript = { readable: true, saving: "succeed" };

    return new ScriptedPlugin(new Map([[first.id, succeeding], [second.id, { readable: true, saving: secondSaving }]]));
};

const withSecondAdd = (build: (operation: BulkPersistChanges) => void) => (operation: BulkPersistChanges) => {
    build(operation);
    operation.resolve<Root>(second.id).adds.push({ id: "s1", name: "S" });
};

const firstRows = (plugin: ScriptedPlugin) => plugin.collectionOf(first).records;

describe("EphemeralDataPlugin saves", () => {

    it("does not save a collection whose changes are empty", async () => {
        const plugin = scripted("fail");
        const result = await runPersist(plugin, schemas, operation => operation.resolve<Root>(second.id));

        expect([result.ok, plugin.collectionOf(second).saves]).toEqual(["success", 0]);
    });

    it("saves every collection once when every save succeeds", async () => {
        const plugin = scripted("succeed");
        await runPersist(plugin, schemas, withSecondAdd(operation => operation.resolve<Root>(first.id).adds.push({ id: "f1", name: "F" })));

        expect([plugin.collectionOf(first).saves, plugin.collectionOf(second).saves]).toEqual([1, 1]);
    });

    it("fails the save with the collection's own error", async () => {
        const result = await runPersist(scripted("fail"), schemas, withSecondAdd(operation => operation.resolve<Root>(first.id).adds.push({ id: "f1", name: "F" })));

        expect(errorOf(result)).toEqual(new Error("save failed"));
    });

    it("re-saves the collections already written when a later one fails", async () => {
        const plugin = scripted("fail");
        await runPersist(plugin, schemas, withSecondAdd(operation => operation.resolve<Root>(first.id).adds.push({ id: "f1", name: "F" })));

        expect([plugin.collectionOf(first).saves, plugin.collectionOf(second).saves]).toEqual([2, 1]);
    });

    it("fails the save when a collection's save throws", async () => {
        const result = await runPersist(scripted("throw"), schemas, withSecondAdd(() => undefined));

        expect(errorOf(result)).toEqual(new Error("save threw"));
    });
});

describe("EphemeralDataPlugin reverts a failed save", () => {

    const seededWith = (secondSaving: SaveBehaviour): ScriptedPlugin => {
        const plugin = scripted(secondSaving);
        plugin.collectionOf(first).add({ id: "f1", name: "before" });
        return plugin;
    };

    it.each<[string, (operation: BulkPersistChanges) => void]>([
        ["an add", operation => operation.resolve<Root>(first.id).adds.push({ id: "f2", name: "added" })],
        ["an update", operation => operation.resolve<Root>(first.id).updates.push({ entity: { id: "f1", name: "after" }, delta: { name: "after" }, changeType: "propertiesChanged" })],
        ["a remove", operation => operation.resolve<Root>(first.id).removes.push({ id: "f1", name: "before" })],
        ["a remove of an absent record", operation => operation.resolve<Root>(first.id).removes.push({ id: "f9", name: "absent" })],
    ])("undoes %s", async (_, build) => {
        const plugin = seededWith("fail");
        await runPersist(plugin, schemas, withSecondAdd(build));

        expect([firstRows(plugin), plugin.collectionOf(second).records]).toEqual([[{ id: "f1", name: "before" }], []]);
    });

    it("removes a record an update created", async () => {
        const plugin = seededWith("fail");
        await runPersist(plugin, schemas, withSecondAdd(operation => operation.resolve<Root>(first.id).updates.push({ entity: { id: "f9", name: "new" }, delta: { name: "new" }, changeType: "propertiesChanged" })));

        expect(firstRows(plugin)).toEqual([{ id: "f1", name: "before" }]);
    });

    it.each<[string, (operation: BulkPersistChanges) => void]>([
        ["an update", operation => operation.resolve<Root>(first.id).updates.push({ entity: { id: "f1", name: "after" }, delta: { name: "after" }, changeType: "propertiesChanged" })],
        ["a remove of an absent record", operation => operation.resolve<Root>(first.id).removes.push({ id: "f9", name: "absent" })],
    ])("still reports the save's error after undoing %s", async (_, build) => {
        const result = await runPersist(seededWith("fail"), schemas, withSecondAdd(build));

        expect(errorOf(result)).toEqual(new Error("save failed"));
    });

    it("undoes the changes already applied when applying one throws", async () => {
        const plugin = new ScriptedPlugin(new Map([[first.id, { readable: true, saving: "succeed", rejectedId: "f3" }]]));
        plugin.collectionOf(first).add({ id: "f1", name: "before" });

        const result = await runPersist(plugin, schemas, operation => {
            const changes = operation.resolve<Root>(first.id);
            changes.adds.push({ id: "f2", name: "added" });
            changes.adds.push({ id: "f3", name: "rejected" });
        });

        expect([errorOf(result), firstRows(plugin)]).toEqual([new Error("add rejected: f3"), [{ id: "f1", name: "before" }]]);
    });
});
