import { describe, expect, it } from "@jest/globals";
import { SchemaCollection } from "../../collections";
import { PluginEventCallbackResult, PluginEventResult, PluginEventResultType } from "../../results";
import { CompiledSchema, s, SchemaId } from "../../schema";
import { UnknownRecord } from "../../utilities";
import { ITranslatedValue, TranslatedArrayValue } from "../translators";
import { DbPluginQueryEvent } from "../types";
import { ExecutedQuery } from "./explain";
import { applyInnerOptions, DEFAULT_SEMI_JOIN_KEY_THRESHOLD, joinInPlugin, JoinInnerSideResult, loadJoinInnerSide } from "./join";
import { Query } from "./Query";
import { QueryOptionsCollection } from "./QueryOptionsCollection";

const teams = s.define("join_in_plugin_teams", {
    id: s.string().key(),
    code: s.string().from("c"),
}).compile();

const members = s.define("join_in_plugin_members", {
    id: s.string().key(),
    teamId: s.string(),
}).compile();

const unregistered = s.define("join_in_plugin_unregistered", {
    id: s.string().key(),
}).compile();

const schemas = new SchemaCollection();
schemas.set(teams.id, teams);
schemas.set(members.id, members);

type Row = UnknownRecord;
type TeamsRoot = typeof teams extends CompiledSchema<infer T> ? T : never;
type Event = DbPluginQueryEvent<Row, Row>;
type OuterEvent = DbPluginQueryEvent<TeamsRoot, Row>;
type Answer = (event: Event) => PluginEventResultType<ITranslatedValue<Row>>;

const rowsOf = (event: Event, rows: Row[]): PluginEventResultType<ITranslatedValue<Row>> =>
    PluginEventResult.success(event.id, new TranslatedArrayValue<Row>(applyInnerOptions(rows, event.operation.options), false));

const storedRows = new Map<SchemaId, Row[]>([
    [teams.id, [{ id: "t1", c: "k1" }, { id: "t2", c: "k2" }]],
    [members.id, [{ id: "m1", teamId: "k1" }, { id: "m2", teamId: "k3" }]],
]);

const fromStore: Answer = event => rowsOf(event, storedRows.get(event.operation.schema.id) ?? []);

class Backend {
    readonly events: Event[] = [];

    constructor(private readonly answer: Answer = fromStore) { }

    readonly query = (event: Event, done: PluginEventCallbackResult<ITranslatedValue<Row>>) => {
        this.events.push(event);
        done(this.answer(event));
    };
}

type JoinSetup = { innerSchema?: CompiledSchema<{}>; join?: boolean };

const eventFor = (setup: JoinSetup = {}, executedQueries: ExecutedQuery[] = []): OuterEvent => {
    const options = new QueryOptionsCollection<Row>();

    if (setup.join !== false) {
        options.add("join", {
            kind: "inner",
            innerSchemaId: (setup.innerSchema ?? members).id,
            outerKey: { propertyName: "code", property: teams.getProperty("code") },
            innerKey: { propertyName: "teamId", property: members.getProperty("teamId") },
            innerOptions: new QueryOptionsCollection<Row>(),
            crossPlugin: false,
            semiJoinKeyThreshold: DEFAULT_SEMI_JOIN_KEY_THRESHOLD,
        });
    }

    return { id: "e", operation: new Query(options, teams), schemas, source: "test", action: "query", explain: true, executedQueries };
};

const runJoin = (backend: Backend, event: OuterEvent = eventFor()): Promise<PluginEventResultType<ITranslatedValue<Row>>> =>
    new Promise(resolve => joinInPlugin(event, backend.query, resolve));

const loadInner = (backend: Backend, event: OuterEvent, outerKeys?: ReadonlySet<string>, innerExecutedQueries?: ExecutedQuery[]): Promise<JoinInnerSideResult> =>
    new Promise(resolve => loadJoinInnerSide(event, backend.query, resolve, outerKeys, innerExecutedQueries));

const valueOf = (result: PluginEventResultType<ITranslatedValue<Row>>) => result.ok === "success" ? result.data : null;

const failing = (error: Error): Answer => event => PluginEventResult.error(event.id, error);

describe("joinInPlugin", () => {

    it("pairs the outer rows with the inner rows that share their key", async () => {
        const result = await runJoin(new Backend());

        expect(valueOf(result)?.value).toEqual([[{ id: "t1", code: "k1" }, { id: "m1", teamId: "k1" }]]);
    });

    it("returns the pairs as an untransformed value", async () => {
        const result = await runJoin(new Backend());

        expect(valueOf(result)?.isTransformed).toBe(false);
    });

    it("narrows the inner read to the stored outer keys", async () => {
        const backend = new Backend();
        await runJoin(backend);

        const inner = backend.events[1];
        const candidates = [{ id: "m8", teamId: "k2" }, { id: "m9", teamId: "k9" }];

        expect(inner == null ? null : applyInnerOptions(candidates, inner.operation.options)).toEqual([{ id: "m8", teamId: "k2" }]);
    });

    it("hands back the outer rows untouched when the join was reported", async () => {
        const event = eventFor();
        const [join] = event.operation.options.get("join");
        if (join != null) {
            event.operation.options.reportMissingCapability(join);
        }

        const result = await runJoin(new Backend(), event);

        expect([valueOf(result)?.value, valueOf(result)?.isTransformed]).toEqual([storedRows.get(teams.id), false]);
    });

    it.each<[string, JoinSetup, string]>([
        ["has no join", { join: false }, "joinInPlugin was called for a query with no join option."],
        ["joins an unregistered collection", { innerSchema: unregistered }, `Cannot join: the inner collection's schema is not registered in this store.  SchemaId: ${String(unregistered.id)}`],
    ])("fails a query that %s", async (_, setup, message) => {
        const result = await runJoin(new Backend(), eventFor(setup));

        expect(result.ok === "error" ? result.error.message : null).toBe(message);
    });

    it("reads nothing for a join to an unregistered collection", async () => {
        const backend = new Backend();
        await runJoin(backend, eventFor({ innerSchema: unregistered }));

        expect(backend.events).toHaveLength(0);
    });

    it("fails when the outer read fails", async () => {
        const result = await runJoin(new Backend(failing(new Error("outer failed"))));

        expect(result.ok === "error" ? result.error : null).toEqual(new Error("outer failed"));
    });

    it("fails when the inner read fails", async () => {
        const result = await runJoin(new Backend(event => event.operation.schema.id === members.id ? PluginEventResult.error(event.id, new Error("inner failed")) : fromStore(event)));

        expect(result.ok === "error" ? result.error : null).toEqual(new Error("inner failed"));
    });

    it.each<[string, Answer]>([
        ["an outer row it cannot read", event => event.operation.schema.id === teams.id ? PluginEventResult.success(event.id, new TranslatedArrayValue<Row>([null], false)) : fromStore(event)],
        ["an inner row it cannot read", event => event.operation.schema.id === members.id ? PluginEventResult.success(event.id, new TranslatedArrayValue<Row>([null], false)) : fromStore(event)],
    ])("fails rather than throwing on %s", async (_, answer) => {
        const result = await runJoin(new Backend(answer));

        expect(result.ok).toBe("error");
    });
});

describe("loadJoinInnerSide", () => {

    it("answers with no inner side for a query without a join", async () => {
        expect(await loadInner(new Backend(), eventFor({ join: false }))).toEqual({ ok: "success" });
    });

    it("answers with the inner rows and their schema", async () => {
        expect(await loadInner(new Backend(), eventFor())).toEqual({
            ok: "success",
            innerSide: { innerSchema: members, innerRows: [{ id: "m1", teamId: "k1" }, { id: "m2", teamId: "k3" }] },
        });
    });

    it("fails a join to an unregistered collection", async () => {
        const result = await loadInner(new Backend(), eventFor({ innerSchema: unregistered }));

        expect(result.ok === "error" ? result.error : null).toEqual(new Error(`Cannot join: the inner collection's schema is not registered in this store.  SchemaId: ${String(unregistered.id)}`));
    });

    it("fails when the inner read fails", async () => {
        const result = await loadInner(new Backend(failing(new Error("inner failed"))), eventFor());

        expect(result).toEqual({ ok: "error", error: new Error("inner failed") });
    });

    it("identifies the inner read as a query derived from the outer one", async () => {
        const backend = new Backend();
        await loadInner(backend, eventFor());

        expect(backend.events.map(event => [event.id, event.action, event.reason])).toEqual([["e-inner", "query", "join inner side"]]);
    });

    it("reports the inner read into the outer read's list by default", async () => {
        const executed: ExecutedQuery[] = [];
        const backend = new Backend();
        await loadInner(backend, eventFor({}, executed));

        expect(backend.events[0]?.executedQueries).toBe(executed);
    });

    it("reports the inner read into the list it is given", async () => {
        const own: ExecutedQuery[] = [];
        const backend = new Backend();
        await loadInner(backend, eventFor(), undefined, own);

        expect(backend.events[0]?.executedQueries).toBe(own);
    });
});
