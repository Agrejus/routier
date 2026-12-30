import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { Result, ResultType } from "../results";
import { logger } from "../utilities";
import { WorkPipeline } from "./TrampolinePipeline";

const silenceErrors = () => jest.spyOn(logger, "error").mockImplementation(() => undefined);

const run = (pipeline: WorkPipeline): ResultType<never>[] => {
    const results: ResultType<never>[] = [];
    pipeline.filter(result => { results.push(result); });
    return results;
};

describe("WorkPipeline", () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    it("reports success once for an empty pipeline", () => {
        expect(run(new WorkPipeline())).toEqual([Result.success()]);
    });

    it("runs units in order and reports success once", () => {
        const order: number[] = [];
        const pipeline = new WorkPipeline();
        pipeline.pipe(done => { order.push(1); done(Result.success()); });
        pipeline.pipe(done => { order.push(2); done(Result.success()); });

        const results = run(pipeline);

        expect([order, results]).toEqual([[1, 2], [Result.success()]]);
    });

    it("runs 100k synchronous units without overflowing the stack", () => {
        const pipeline = new WorkPipeline();
        let count = 0;
        for (let i = 0; i < 100_000; i++) {
            pipeline.pipe(done => { count++; done(Result.success()); });
        }

        const results = run(pipeline);

        expect([count, results]).toEqual([100_000, [Result.success()]]);
    });

    it("reports a unit's error once and logs it with the unit index", () => {
        const errorLog = silenceErrors();
        const failure = new Error("reported");
        const pipeline = new WorkPipeline();
        pipeline.pipe(done => done(Result.success()));
        pipeline.pipe(done => done(Result.error(failure)));

        const results = run(pipeline);

        expect([results, errorLog.mock.calls]).toEqual([
            [Result.error(failure)],
            [["Error reported by AsyncPipeline at index 1:", failure]],
        ]);
    });

    it("reports a thrown error once and logs it with the unit index", () => {
        const errorLog = silenceErrors();
        const failure = new Error("thrown");
        const pipeline = new WorkPipeline();
        pipeline.pipe(() => { throw failure; });

        const results = run(pipeline);

        expect([results, errorLog.mock.calls]).toEqual([
            [Result.error(failure)],
            [["Error thrown by processor at index 0 or its callback:", failure]],
        ]);
    });

    it("does not run units after a failing one", () => {
        silenceErrors();
        let laterRan = false;
        const pipeline = new WorkPipeline();
        pipeline.pipe(done => done(Result.error(new Error("stop"))));
        pipeline.pipe(done => { laterRan = true; done(Result.success()); });

        run(pipeline);

        expect(laterRan).toBe(false);
    });

    it("reports an error once when the unit swallows what its callback throws", () => {
        silenceErrors();
        const failure = new Error("reported");
        const pipeline = new WorkPipeline();
        pipeline.pipe(done => {
            try {
                done(Result.error(failure));
            } catch {
                return;
            }
        });

        expect(run(pipeline)).toEqual([Result.error(failure)]);
    });

    it.each([
        ["synchronously", (work: () => void) => work()],
        ["asynchronously", (work: () => void) => queueMicrotask(work)],
    ])("ignores a success reported %s after an error", async (_timing, schedule) => {
        silenceErrors();
        const failure = new Error("first");
        const pipeline = new WorkPipeline();
        pipeline.pipe(done => {
            schedule(() => {
                done(Result.error(failure));
                done(Result.success());
            });
        });

        const results = run(pipeline);
        await new Promise<void>(resolve => setImmediate(resolve));

        expect(results).toEqual([Result.error(failure)]);
    });

    it("lets an error thrown by done escape filter", () => {
        silenceErrors();
        const failure = new Error("done failed");
        const pipeline = new WorkPipeline();
        pipeline.pipe(done => done(Result.success()));

        expect(() => pipeline.filter(() => { throw failure; })).toThrow(failure);
    });

    it("logs an error thrown by done as a trampoline failure", () => {
        const errorLog = silenceErrors();
        const failure = new Error("done failed");
        const pipeline = new WorkPipeline();
        pipeline.pipe(done => done(Result.success()));
        let calls = 0;

        pipeline.filter(() => {
            calls++;
            if (calls === 1) {
                throw failure;
            }
        });

        expect(errorLog.mock.calls).toEqual([["Error during trampoline step execution:", failure]]);
    });

    it("logs only the reported error when done throws while handling it", () => {
        const errorLog = silenceErrors();
        const failure = new Error("reported");
        const pipeline = new WorkPipeline();
        pipeline.pipe(done => done(Result.error(failure)));
        let calls = 0;

        pipeline.filter(() => {
            calls++;
            if (calls === 1) {
                throw new Error("done failed");
            }
        });

        expect(errorLog.mock.calls).toEqual([["Error reported by AsyncPipeline at index 0:", failure]]);
    });

    it("ignores a late callback after done threw", () => {
        silenceErrors();
        const callbacks: ((result: ResultType<never>) => void)[] = [];
        const pipeline = new WorkPipeline();
        pipeline.pipe(done => { callbacks.push(done); });
        let calls = 0;
        pipeline.filter(() => {
            calls++;
            if (calls === 1) {
                throw new Error("done failed");
            }
        });
        callbacks[0]?.(Result.success());
        const callsAfterFailure = calls;

        callbacks[0]?.(Result.success());

        expect(calls).toBe(callsAfterFailure);
    });
});
