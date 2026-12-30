import { describe, expect, it } from "@jest/globals";
import type { TlaValue } from "./tlaValue";
import { ABSENT, UnsyncedQueueWorld, type EntityValues, type QueueOp } from "./unsyncedQueueWorld";

const PRESENT: EntityValues = { e1: 0, e2: 0, e3: 0 };

const write = (entity: number, kind: "add" | "update" | "remove"): QueueOp => ({ op: "write", entity, kind });
const deliver = (pick = 0): QueueOp => ({ op: "deliver", pick });
const deliverDup = (pick = 0): QueueOp => ({ op: "deliverDup", pick });
const step = (op: "flush" | "reject" | "dropResponse" | "timeout" | "settle" | "revalidate" | "revive"): QueueOp => ({ op });

const stepsOf = (trace: TlaValue): readonly TlaValue[] => {
    const steps = trace.kind === "record" ? trace.fields["steps"] : undefined;
    return steps?.kind === "seq" ? steps.items : [];
};

const actionOf = (event: TlaValue): string => {
    const action = event.kind === "record" ? event.fields["action"] : undefined;
    return action?.kind === "string" ? action.value : "";
};

const actionsOf = (world: UnsyncedQueueWorld): string[] => stepsOf(world.trace()).map(actionOf);

const ran = async (ops: readonly QueueOp[], stale = false): Promise<UnsyncedQueueWorld> => {
    const world = new UnsyncedQueueWorld(PRESENT, stale);
    await world.run(ops);
    return world;
};

describe("UnsyncedQueueWorld", () => {
    it("records a duplicated delivery and a lost answer as separate steps and retries the row", async () => {
        const world = await ran([write(0, "update"), step("flush"), deliverDup(), step("dropResponse"), deliver(), step("settle")]);

        expect([actionsOf(world), await world.pendingCount()]).toEqual([["Enqueue", "FlushRead", "DeliverDup", "DropResponse", "Deliver", "RecordFailure"], 1]);
    });

    it("rejects only the request in flight and leaves an older one on the network", async () => {
        const world = await ran([write(0, "update"), step("flush"), step("timeout"), step("settle"), write(0, "update"), step("flush"), step("reject"), deliver()], true);

        expect(actionsOf(world)).toEqual(["Enqueue", "FlushRead", "Timeout", "RecordFailure", "Enqueue", "FlushRead", "Reject", "Deliver"]);
    });

    it("ignores a reject once the request in flight has an answer", async () => {
        const world = await ran([write(0, "update"), step("flush"), deliverDup(), step("reject"), step("settle")]);

        expect(actionsOf(world)).toEqual(["Enqueue", "FlushRead", "DeliverDup", "Confirm"]);
    });

    it("does not let a late answer to an earlier request settle the one in flight", async () => {
        const world = await ran([write(0, "update"), step("flush"), step("timeout"), step("settle"), write(0, "update"), step("flush"), deliver(), step("settle")], true);

        expect([actionsOf(world), await world.pendingCount()]).toEqual([["Enqueue", "FlushRead", "Timeout", "RecordFailure", "Enqueue", "FlushRead", "Deliver"], 1]);
    });

    it("changes nothing when settling a request that has no answer yet", async () => {
        const world = await ran([write(0, "update"), step("flush"), step("settle")]);

        expect([actionsOf(world), await world.pendingCount()]).toEqual([["Enqueue", "FlushRead"], 1]);
    });

    it("ends a drain by revalidating", async () => {
        const world = await ran([write(0, "update")]);
        await world.drain();

        expect(actionsOf(world).at(-1)).toBe("Revalidate");
    });

    it("writes the entity the index names", async () => {
        const world = await ran([write(1, "update")]);

        expect([world.localValue("e1"), world.localValue("e2")]).toEqual([0, 1]);
    });

    it("writes the first entity for an index outside the entities", async () => {
        const world = await ran([write(-1, "update")]);

        expect(world.localValue("e1")).toBe(1);
    });

    it("shows a revived remove as absent again", async () => {
        const world = await ran([write(0, "remove"), step("flush"), step("reject"), step("settle"), step("revalidate"), step("revive")]);

        expect([world.localValue("e1"), actionsOf(world).slice(-2)]).toEqual([ABSENT, ["Revive", "ShowRevived"]]);
    });
});
