import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { OptimisticConcurrencyError } from "@routier/core/errors";
import { BatchingDbPlugin } from "@routier/core/plugins/BatchingDbPlugin";
import { namesIn, readEvent, seedEvent, writeEvent, type PlannedWrite, type Table } from "@routier/core/plugins/BatchingDbPlugin.test.helpers";
import { ScheduledPlugin, SharedMemoryPlugin } from "@routier/core/plugins/scheduledPlugin.test.helpers";
import { linearize, type SequentialModel } from "./linearizability";
import { HistoryRecorder } from "./linearizabilityHistory";

type Input = { readonly kind: "write"; readonly write: PlannedWrite } | { readonly kind: "read"; readonly table: Table };

type Tables = Readonly<Record<Table, readonly string[]>>;

const tablesModel: SequentialModel<Tables, Input, string> = {
    initial: { left: [], right: [] },
    apply: (state, input) => {
        if (input.kind === "read") {
            return { state, output: state[input.table].join(",") };
        }
        if (input.write.isRejected) {
            return { state, output: "rejected" };
        }
        const added = (table: Table): readonly string[] =>
            input.write.tables.includes(table) ? [...state[table], input.write.name].sort() : state[table];
        return { state: { left: added("left"), right: added("right") }, output: "success" };
    },
    matches: (expected, actual) => expected === actual,
    fingerprint: state => JSON.stringify(state),
};

const table = fc.constantFrom<Table>("left", "right");

const plannedInputs = fc
    .array(fc.oneof(
        fc.record({ kind: fc.constant("write" as const), tables: fc.subarray(["left", "right"] as const, { minLength: 1 }), isRejected: fc.boolean() }),
        fc.record({ kind: fc.constant("read" as const), table }),
    ), { minLength: 1, maxLength: 7 })
    .map(list => list.map((planned, index): Input => planned.kind === "read"
        ? planned
        : { kind: "write", write: { name: `w${index}`, tables: planned.tables, isRejected: planned.isRejected } }));

const perform = (batching: BatchingDbPlugin, input: Input, answer: (output: string) => void): void => {
    if (input.kind === "read") {
        batching.query(readEvent("read", input.table), result => answer(result.ok === "error" ? "error" : namesIn(result.data.value).join(",")));
        return;
    }
    batching.bulkPersist(writeEvent(input.write), result => {
        if (result.ok === "success") {
            answer("success");
            return;
        }
        answer(OptimisticConcurrencyError.is(result.error) ? "rejected" : "error");
    });
};

describe("BatchingDbPlugin histories", () => {
    it("are explained by applying each call alone, in some order inside its own window", async () => {
        await fc.assert(fc.asyncProperty(fc.scheduler(), plannedInputs, fc.boolean(), async (scheduler, inputs, isAtomic) => {
            const memory = new SharedMemoryPlugin();
            await new Promise(resolve => memory.bulkPersist(seedEvent(), resolve));
            const batching = new BatchingDbPlugin(new ScheduledPlugin(memory, scheduler), { isAtomic, maxBatchSize: 2 });
            const recorder = new HistoryRecorder<Input, string>();
            const started = inputs.map(input => scheduler.schedule(Promise.resolve(input.kind), input.kind).then(() => perform(batching, input, recorder.invoke(input))));

            await scheduler.waitFor(Promise.all(started));
            await scheduler.waitIdle();

            expect(recorder.answerCounts).toEqual(inputs.map(() => 1));
            expect(linearize(recorder.history, tablesModel)).toMatchObject({ kind: "linearizable" });
        }));
    });
});
