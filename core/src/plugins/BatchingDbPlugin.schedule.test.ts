import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { BulkPersistResult } from "../collections";
import { OptimisticConcurrencyError, PluginDestroyedError } from "../errors";
import { PluginEventPartialResultType } from "../results";
import { BatchingDbPlugin } from "./BatchingDbPlugin";
import { AppliedWrites, PlannedWrite, seedEvent, tables, writeEvent } from "./BatchingDbPlugin.test.helpers";
import { ScheduledPlugin, SharedMemoryPlugin } from "./scheduledPlugin.test.helpers";

type Outcome = "success" | "rejected" | "destroyed" | "other";

type Scenario = {
    readonly writes: readonly PlannedWrite[];
    readonly isAtomic: boolean;
    readonly maxBatchSize: number;
    readonly destroys: boolean;
};

type Answered = {
    readonly write: PlannedWrite;
    readonly answers: readonly Outcome[];
};

type Run = {
    readonly applied: AppliedWrites;
    readonly arrival: readonly string[];
    readonly answered: readonly Answered[];
};

const outcomeOf = (result: PluginEventPartialResultType<BulkPersistResult>): Outcome => {
    if (result.ok === "success") {
        return "success";
    }
    if (OptimisticConcurrencyError.is(result.error)) {
        return "rejected";
    }
    return result.error instanceof PluginDestroyedError ? "destroyed" : "other";
};

const deserved = (write: PlannedWrite, answer: Outcome | undefined): Outcome => {
    if (answer === "destroyed") {
        return "destroyed";
    }
    return write.isRejected ? "rejected" : "success";
};

const plannedWrites = fc
    .array(fc.record({ tables: fc.subarray(["left", "right"] as const, { minLength: 1 }), isRejected: fc.boolean() }), { minLength: 1, maxLength: 5 })
    .map(list => list.map((write, index): PlannedWrite => ({ name: `w${index}`, ...write })));

const scenarios = fc.record({
    writes: plannedWrites,
    isAtomic: fc.boolean(),
    maxBatchSize: fc.integer({ min: 1, max: 3 }),
    destroys: fc.boolean(),
});

const run = async (scheduler: fc.Scheduler, scenario: Scenario): Promise<Run> => {
    const memory = new SharedMemoryPlugin();
    await new Promise(resolve => memory.bulkPersist(seedEvent(), resolve));
    const applied = new AppliedWrites(new ScheduledPlugin(memory, scheduler));
    const batching = new BatchingDbPlugin(applied, { isAtomic: scenario.isAtomic, maxBatchSize: scenario.maxBatchSize });
    const arrival: string[] = [];
    const answered = scenario.writes.map(write => {
        const answers: Outcome[] = [];
        const submitted = scheduler.schedule(Promise.resolve(write.name), `submit ${write.name}`).then(() => {
            arrival.push(write.name);
            batching.bulkPersist(writeEvent(write), result => answers.push(outcomeOf(result)));
        });
        return { write, answers, submitted };
    });
    const destroyed = scenario.destroys
        ? scheduler.schedule(Promise.resolve("destroy"), "destroy").then(() => batching.destroy({ id: "destroy", schemas: seedEvent().schemas, source: "test", action: "destroy" }, () => undefined))
        : Promise.resolve();
    await scheduler.waitFor(Promise.all([...answered.map(entry => entry.submitted), destroyed]));
    await scheduler.waitIdle();
    return { applied, arrival, answered };
};

const timesApplied = (outcome: Run, name: string, schema: string): number =>
    outcome.applied.applications.filter(application => application.name === name && application.schema === schema).length;

describe("BatchingDbPlugin under scheduled interleavings", () => {

    it("reruns a failed merged batch so each write lands once", async () => {
        const scheduler = fc.schedulerFor(Array.from({ length: 11 }, (_, index) => index + 1));
        const writes: PlannedWrite[] = [
            { name: "w0", tables: ["left"], isRejected: false },
            { name: "w1", tables: ["right"], isRejected: true },
            { name: "w2", tables: ["left"], isRejected: false },
        ];

        const outcome = await run(scheduler, { writes, isAtomic: true, maxBatchSize: 3, destroys: false });

        expect(outcome.applied.calls).toEqual([["w0"], ["w1", "w2"], ["w1"], ["w2"]]);
        expect(outcome.answered.map(entry => entry.answers)).toEqual([["success"], ["rejected"], ["success"]]);
        expect(timesApplied(outcome, "w2", String(tables.left.id))).toBe(1);
    });

    it("answers every write once with the result its own rows earned", async () => {
        await fc.assert(fc.asyncProperty(fc.scheduler(), scenarios, async (scheduler, scenario) => {
            const outcome = await run(scheduler, scenario);

            for (const { write, answers } of outcome.answered) {
                expect(answers).toHaveLength(1);
                expect(answers[0]).toBe(deserved(write, answers[0]));
                for (const table of write.tables) {
                    expect(timesApplied(outcome, write.name, String(tables[table].id))).toBe(answers[0] === "success" ? 1 : 0);
                }
            }
        }));
    });

    it("merges only with isAtomic, never past the ceiling, and keeps arrival order per table", async () => {
        await fc.assert(fc.asyncProperty(fc.scheduler(), scenarios, async (scheduler, scenario) => {
            const outcome = await run(scheduler, scenario);
            const largest = Math.max(0, ...outcome.applied.calls.map(call => call.length));

            expect(largest).toBeLessThanOrEqual(scenario.isAtomic ? scenario.maxBatchSize : 1);
            for (const table of Object.values(tables)) {
                const order = outcome.applied.applications
                    .filter(application => application.schema === String(table.id))
                    .map(application => outcome.arrival.indexOf(application.name));
                expect(order).toEqual([...order].sort((a, b) => a - b));
            }
            expect(outcome.applied.destroyedWhileWriting).toBe(false);
        }));
    });
});
