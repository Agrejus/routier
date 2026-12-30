import { describe, expect, it } from "@jest/globals";
import { CompiledSchema, InferType, s } from "../schema";
import { DEFAULT_SEMI_JOIN_KEY_THRESHOLD, JoinKeyReference } from "./query/join";
import { QueryOptionsCollection } from "./query/QueryOptionsCollection";
import { errorOf, runQuery, schemasOf, ScriptedPlugin } from "./EphemeralDataPlugin.test.helpers";

const teams = s.define("ephemeral_join_teams", {
    id: s.string().key(),
    name: s.string(),
}).compile();

type Team = InferType<typeof teams>;

const coded = s.define("ephemeral_join_coded", {
    id: s.string().key(),
    code: s.string().from("c"),
}).compile();

const members = s.define("ephemeral_join_members", {
    id: s.string().key(),
    teamId: s.string(),
}).compile();

const unregistered = s.define("ephemeral_join_unregistered", {
    id: s.string().key(),
    teamId: s.string(),
}).compile();

const schemas = schemasOf(teams, coded, members);

const keyOf = <T extends {}>(schema: CompiledSchema<T>, name: string): JoinKeyReference => ({
    propertyName: name,
    property: schema.properties.find(property => property.name === name) ?? null,
});

type JoinSetup = {
    inner?: CompiledSchema<{}>;
    outerKey?: JoinKeyReference;
    innerKey?: JoinKeyReference;
};

const joining = <T extends {}>(setup: JoinSetup = {}) => (options: QueryOptionsCollection<T>) => options.add("join", {
    kind: "inner",
    innerSchemaId: (setup.inner ?? members).id,
    outerKey: setup.outerKey ?? keyOf(teams, "id"),
    innerKey: setup.innerKey ?? keyOf(members, "teamId"),
    innerOptions: new QueryOptionsCollection<{}>(),
    crossPlugin: false,
    semiJoinKeyThreshold: DEFAULT_SEMI_JOIN_KEY_THRESHOLD,
});

const seeded = (readable = true): ScriptedPlugin => {
    const plugin = new ScriptedPlugin(new Map([[members.id, { readable, saving: "succeed" }]]));
    const teamRows = plugin.collectionOf(teams);
    teamRows.add({ id: "t1", name: "One" });
    teamRows.add({ id: "t2", name: "Two" });
    const memberRows = plugin.collectionOf(members);
    memberRows.add({ id: "m1", teamId: "t1" });
    memberRows.add({ id: "m2", teamId: "t1" });
    memberRows.add({ id: "m3", teamId: "t3" });
    return plugin;
};

const expectedPairs = [
    [{ id: "t1", name: "One" }, { id: "m1", teamId: "t1" }],
    [{ id: "t1", name: "One" }, { id: "m2", teamId: "t1" }],
];

describe("EphemeralDataPlugin joins", () => {

    it("pairs the outer rows with the inner rows that share their key", async () => {
        const { result } = await runQuery(seeded(), teams, schemas, joining<Team>());

        expect(result.ok === "success" ? result.data.value : null).toEqual(expectedPairs);
    });

    it("reports the inner read narrowed by the outer keys", async () => {
        const { executed } = await runQuery(seeded(), teams, schemas, joining<Team>());

        expect(executed.map(query => query.note)).toEqual([
            "returned 2 in-memory records",
            "the join's inner side: returned 2 in-memory records, narrowed by 2 outer keys",
        ]);
    });

    it("pairs on an inner key that carries only its name", async () => {
        const { result } = await runQuery(seeded(), teams, schemas, joining<Team>({ innerKey: { propertyName: "teamId", property: null } }));

        expect(result.ok === "success" ? result.data.value : null).toEqual(expectedPairs);
    });

    it("narrows the inner read by an outer key stored under another name", async () => {
        const plugin = seeded();
        plugin.collectionOf(coded).add({ id: "k1", c: "t1" });

        const { result } = await runQuery(plugin, coded, schemas, joining<InferType<typeof coded>>({ outerKey: keyOf(coded, "code") }));

        expect(result.ok === "success" ? result.data.value : null).toEqual([
            [{ id: "k1", code: "t1" }, { id: "m1", teamId: "t1" }],
            [{ id: "k1", code: "t1" }, { id: "m2", teamId: "t1" }],
        ]);
    });

    it("leaves a join the plugin reported to the datastore", async () => {
        const { executed } = await runQuery(seeded(), teams, schemas, options => {
            joining<Team>()(options);
            options.reportMissingCapability(options.get("join")[0]);
        });

        expect(executed).toHaveLength(1);
    });

    it("fails a join to a collection the store does not know", async () => {
        const { result } = await runQuery(seeded(), teams, schemas, joining<Team>({ inner: unregistered, innerKey: keyOf(unregistered, "teamId") }));

        expect(errorOf(result)?.message).toMatch(/^Cannot join: the inner collection's schema is not registered in this store\./);
    });

    it("fails a join whose inner collection cannot be read", async () => {
        const { result } = await runQuery(seeded(false), teams, schemas, joining<Team>());

        expect(errorOf(result)).toEqual(new Error("unreadable"));
    });
});
