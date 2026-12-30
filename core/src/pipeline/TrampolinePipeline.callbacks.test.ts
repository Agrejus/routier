import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { Result, ResultType } from "../results";
import { logger } from "../utilities";
import { TrampolinePipeline } from "./TrampolinePipeline";

const silenceErrors = () => jest.spyOn(logger, "error").mockImplementation(() => undefined);

describe("TrampolinePipeline", () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    describe("call counts, logging and callback failures", () => {
        it("calls done once for an empty pipeline", () => {
            let calls = 0;

            new TrampolinePipeline<number>().filter<number>(1, () => { calls++; });

            expect(calls).toBe(1);
        });

        it("logs a reported error once, naming the processor index", () => {
            const errorLog = silenceErrors();
            const failure = new Error("reported");
            const pipeline = new TrampolinePipeline<number>()
                .pipe<number>((data, done) => done(data))
                .pipe<number>((data, done) => done(data, failure));

            pipeline.filter<number>(0, () => undefined);

            expect(errorLog.mock.calls).toEqual([["Error reported by processor at index 1:", failure]]);
        });

        it("logs a thrown error once, naming the processor index", () => {
            const errorLog = silenceErrors();
            const failure = new Error("thrown");
            const pipeline = new TrampolinePipeline<number>()
                .pipe<number>(() => { throw failure; });

            pipeline.filter<number>(0, () => undefined);

            expect(errorLog.mock.calls).toEqual([["Error thrown by processor at index 0 or its callback:", failure]]);
        });

        it("reports a thrown error to done with the data it reached", () => {
            silenceErrors();
            const failure = new Error("thrown");
            const received: [number, Error][] = [];
            const pipeline = new TrampolinePipeline<number>()
                .pipe<number>((data, done) => done(data + 1))
                .pipe<number>(() => { throw failure; });

            pipeline.filter<number>(1, (data, error) => { received.push([data, error]); });

            expect(received).toEqual([[2, failure]]);
        });

        it("reports an error once when the processor swallows what its callback throws", () => {
            silenceErrors();
            const failure = new Error("reported");
            const errors: Error[] = [];
            const pipeline = new TrampolinePipeline<number>()
                .pipe<number>((data, done) => {
                    try {
                        done(data, failure);
                    } catch {
                        return;
                    }
                });

            pipeline.filter<number>(0, (_data, error) => { errors.push(error); });

            expect(errors).toEqual([failure]);
        });

        it.each([
            ["synchronously", (run: () => void) => run()],
            ["asynchronously", (run: () => void) => queueMicrotask(run)],
        ])("ignores a success reported %s after an error", async (_timing, schedule) => {
            silenceErrors();
            const errors: (Error | undefined)[] = [];
            const pipeline = new TrampolinePipeline<number>()
                .pipe<number>((data, done) => {
                    schedule(() => {
                        done(data, new Error("first"));
                        done(data);
                    });
                });

            pipeline.filter<number>(0, (_data, error) => { errors.push(error); });
            await new Promise<void>(resolve => setImmediate(resolve));

            expect(errors).toHaveLength(1);
        });

        it("lets an error thrown by done escape filter", () => {
            silenceErrors();
            const failure = new Error("done failed");
            const pipeline = new TrampolinePipeline<number>()
                .pipe<number>((data, done) => done(data));

            expect(() => pipeline.filter<number>(0, () => { throw failure; })).toThrow(failure);
        });

        it("logs an error thrown by done as a trampoline failure", () => {
            const errorLog = silenceErrors();
            const failure = new Error("done failed");
            const pipeline = new TrampolinePipeline<number>()
                .pipe<number>((data, done) => done(data));
            let calls = 0;

            pipeline.filter<number>(0, () => {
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
            const pipeline = new TrampolinePipeline<number>()
                .pipe<number>((data, done) => done(data, failure));
            let calls = 0;

            pipeline.filter<number>(0, () => {
                calls++;
                if (calls === 1) {
                    throw new Error("done failed");
                }
            });

            expect(errorLog.mock.calls).toEqual([["Error reported by processor at index 0:", failure]]);
        });

        it("ignores a late callback after done threw", () => {
            silenceErrors();
            const callbacks: ((result: number) => void)[] = [];
            const pipeline = new TrampolinePipeline<number>()
                .pipe<number>((_data, done) => { callbacks.push(done); });
            let calls = 0;
            pipeline.filter<number>(0, () => {
                calls++;
                if (calls === 1) {
                    throw new Error("done failed");
                }
            });
            callbacks[0]?.(1);
            const callsAfterFailure = calls;

            callbacks[0]?.(2);

            expect(calls).toBe(callsAfterFailure);
        });
    });

    describe("pipeEach", () => {
        const sum = (previous: ResultType<number>, current: ResultType<number>): ResultType<number> =>
            Result.success((previous.ok === Result.SUCCESS ? previous.data : 0) + (current.ok === Result.SUCCESS ? current.data : 0));

        it("adds one step per item and folds each item into the running result", () => {
            const payloads: ResultType<number>[] = [];
            const pipeline = new TrampolinePipeline<ResultType<number>, number>();
            pipeline.pipeEach([1, 2, 3], (payload, done) => { payloads.push(payload); done(payload); }, sum);
            let received: ResultType<number> | undefined;

            pipeline.filter<ResultType<number>>(Result.success(10), data => { received = data; });

            expect(payloads).toEqual([Result.success(11), Result.success(13), Result.success(16)]);
            expect(received).toEqual(Result.success(16));
        });

        it("adds no steps for an empty item list", () => {
            const pipeline = new TrampolinePipeline<ResultType<number>, number>();
            pipeline.pipeEach([], (payload, done) => done(Result.success(payload.ok === Result.SUCCESS ? payload.data + 100 : 0)), sum);
            let received: ResultType<number> | undefined;

            pipeline.filter<ResultType<number>>(Result.success(10), data => { received = data; });

            expect(received).toEqual(Result.success(10));
        });
    });
});
