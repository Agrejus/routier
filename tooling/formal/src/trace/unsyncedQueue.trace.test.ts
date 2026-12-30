import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { join } from "node:path";
import { checkTraces } from "./traceCheck";
import { tla, type TlaValue } from "./tlaValue";
import { ABSENT, UnsyncedQueueWorld, type EntityValues, type QueueOp } from "./unsyncedQueueWorld";

const TLC_TIMEOUT_MS = 120000;

const check = (traces: readonly TlaValue[]) =>
    checkTraces({
        modelDirectory: join(__dirname, "..", "..", "tla", "UnsyncedQueue"),
        traceModule: "UnsyncedQueueTrace",
        dataModule: "UnsyncedQueueTraceData",
        config: "Trace.cfg",
        traces,
    });

const PRESENT: EntityValues = { e1: 0, e2: 0, e3: 0 };
const EMPTY: EntityValues = { e1: ABSENT, e2: ABSENT, e3: ABSENT };

const write = (entity: number, kind: "add" | "update" | "remove"): QueueOp => ({ op: "write", entity, kind });
const deliver = (pick = 0): QueueOp => ({ op: "deliver", pick });
const step = (op: "flush" | "reject" | "dropResponse" | "timeout" | "settle" | "revalidate" | "revive"): QueueOp => ({ op });

type Scenario = { readonly start: EntityValues; readonly ops: readonly QueueOp[] };

const scenarios: Readonly<Record<string, Scenario>> = {
    "an edit made while its row is in flight stays queued": {
        start: PRESENT,
        ops: [write(0, "update"), step("flush"), write(0, "update"), deliver(), step("settle"), step("flush"), deliver(), step("settle"), step("revalidate")],
    },
    "a confirmed remove retires the add it supersedes": {
        start: EMPTY,
        ops: [write(1, "add"), step("flush"), { op: "dropRequest", pick: 0 }, step("settle"), write(1, "remove"), step("revalidate"), step("flush"), deliver(), step("settle"), step("revalidate")],
    },
    "a lost acknowledgement replays and the server dedupes it": {
        start: EMPTY,
        ops: [write(0, "add"), step("flush"), deliver(), step("dropResponse"), step("settle"), step("flush"), deliver(), step("settle"), step("revalidate")],
    },
    "a duplicated request lands twice and changes nothing the second time": {
        start: PRESENT,
        ops: [write(2, "update"), step("flush"), { op: "deliverDup", pick: 0 }, step("settle"), write(2, "update"), step("flush"), deliver(1), deliver(0), step("settle"), step("revalidate")],
    },
    "a dead letter stops shielding and a retry shows it again": {
        start: PRESENT,
        ops: [write(0, "update"), step("flush"), step("reject"), step("settle"), step("revalidate"), step("revive"), step("flush"), deliver(), step("settle"), step("revalidate")],
    },
    "a confirmed change retires an older dead letter for the same row": {
        start: PRESENT,
        ops: [write(0, "remove"), step("flush"), step("reject"), step("settle"), write(0, "add"), step("flush"), deliver(), step("settle"), step("revive"), step("revalidate")],
    },
};

const record = async (scenario: Scenario, stale = false): Promise<UnsyncedQueueWorld> => {
    const world = new UnsyncedQueueWorld(scenario.start, stale);
    await world.run(scenario.ops);
    return world;
};

const opArbitrary: fc.Arbitrary<QueueOp> = fc.oneof(
    { arbitrary: fc.tuple(fc.nat(2), fc.constantFrom("add" as const, "update" as const, "remove" as const)).map(([entity, kind]) => write(entity, kind)), weight: 4 },
    { arbitrary: fc.tuple(fc.constantFrom("deliver" as const, "deliverDup" as const, "dropRequest" as const), fc.nat(3)).map(([op, pick]): QueueOp => ({ op, pick })), weight: 3 },
    { arbitrary: fc.constantFrom("flush" as const, "settle" as const).map(step), weight: 4 },
    { arbitrary: fc.constantFrom("reject" as const, "dropResponse" as const, "timeout" as const, "revalidate" as const, "revive" as const).map(step), weight: 2 },
);

const presence = fc.constantFrom(ABSENT, 0);

const startArbitrary: fc.Arbitrary<EntityValues> = fc.tuple(presence, presence, presence).map(([e1, e2, e3]) => ({ e1, e2, e3 }));

const withoutRows = (trace: TlaValue, action: string): TlaValue => {
    if (trace.kind !== "record") {
        return trace;
    }
    const steps = trace.fields["steps"];
    if (steps === undefined || steps.kind !== "seq") {
        return trace;
    }
    return tla.record({
        ...trace.fields,
        steps: tla.seq(steps.items.map(event =>
            event.kind === "record" && event.fields["action"]?.kind === "string" && event.fields["action"].value === action
                ? tla.record({ ...event.fields, rows: tla.set([]) })
                : event)),
    });
};

describe("UnsyncedQueue trace checking", () => {
    it("accepts the traces the real queue leaves in the hand-written scenarios", async () => {
        const worlds = await Promise.all(Object.values(scenarios).map(scenario => record(scenario)));

        const result = await check(worlds.map(world => world.trace()));

        expect(result.verdict.kind).toBe("passed");
    }, TLC_TIMEOUT_MS);

    it("accepts the traces of generated operation sequences against a faulty network", async () => {
        const traces: TlaValue[] = [];

        await fc.assert(
            fc.asyncProperty(startArbitrary, fc.array(opArbitrary, { maxLength: 40 }), fc.boolean(), async (start, ops, stale) => {
                const world = new UnsyncedQueueWorld(start, stale);
                await world.run(ops);
                await world.drain();
                traces.push(world.trace());

                expect(await world.pendingCount()).toBe(0);
            }),
        );
        const result = await check(traces);

        expect(result.verdict.kind).toBe("passed");
    }, TLC_TIMEOUT_MS + (fc.readConfigureGlobal().numRuns ?? 100) * 100);

    it("rejects a trace in which a confirm drops a newer edit", async () => {
        const world = await record(scenarios["an edit made while its row is in flight stays queued"] ?? { start: PRESENT, ops: [] });

        const result = await check([withoutRows(world.trace(), "Confirm")]);

        expect(result.verdict).toMatchObject({ kind: "violated", property: "Error: Deadlock reached." });
    }, TLC_TIMEOUT_MS);

    it("drops a timed-out request that lands after the newer edit that superseded it", async () => {
        const world = await record({
            start: PRESENT,
            ops: [write(0, "update"), step("flush"), step("timeout"), step("settle"), write(0, "update"), step("flush"), deliver(1), step("settle"), deliver(0), step("revalidate")],
        }, true);

        const result = await check([world.trace()]);

        expect([result.verdict.kind, world.serverValue("e1"), world.localValue("e1")]).toEqual(["passed", 2, 2]);
    }, TLC_TIMEOUT_MS);

    it("drops a timed-out update that lands after a remove of the same row", async () => {
        const world = await record({
            start: PRESENT,
            ops: [write(0, "update"), step("flush"), step("timeout"), step("settle"), write(0, "remove"), step("flush"), deliver(1), step("settle"), deliver(0), step("revalidate")],
        }, true);

        const result = await check([world.trace()]);

        expect([result.verdict.kind, world.serverValue("e1"), world.localValue("e1")]).toEqual(["passed", ABSENT, ABSENT]);
    }, TLC_TIMEOUT_MS);

    it("drops a late request for a dead-lettered remove after the add that retired it (defect #119)", async () => {
        const world = await record({
            start: PRESENT,
            ops: [write(0, "remove"), step("flush"), step("timeout"), step("settle"), step("flush"), step("reject"), step("settle"), write(0, "add"), step("flush"), deliver(1), step("settle"), deliver(0), step("revalidate")],
        }, true);

        const result = await check([world.trace()]);

        expect([result.verdict.kind, world.serverValue("e1"), world.localValue("e1")]).toEqual(["passed", 2, 2]);
    }, TLC_TIMEOUT_MS);
});
