import { afterEach, describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { TrampolinePipeline } from "./TrampolinePipeline";

type Timing = "sync" | "microtask" | "macrotask";

type Step = { timing: Timing; multiplier: number; addend: number };

type Failure = { index: number; timing: Timing; mode: "reported" | "thrown" };

type Outcome<T> = { calls: number; data: T | undefined; error: Error | undefined };

type Tagged = { failAt: number; value: number };

const MODULUS = 1_000_003;

const timingArbitrary = fc.constantFrom<Timing>("sync", "microtask", "macrotask");

const stepArbitrary: fc.Arbitrary<Step> = fc.record({
    timing: timingArbitrary,
    multiplier: fc.integer({ min: 1, max: 9 }),
    addend: fc.integer({ min: -50, max: 50 }),
});

const chainArbitrary = fc.array(stepArbitrary, { maxLength: 30 });

const failingChainArbitrary = fc.array(stepArbitrary, { minLength: 1, maxLength: 30 }).chain(steps =>
    fc.record({
        steps: fc.constant(steps),
        failure: fc.record({
            index: fc.integer({ min: 0, max: steps.length - 1 }),
            timing: timingArbitrary,
            mode: fc.constantFrom<Failure["mode"]>("reported", "thrown"),
        }),
    }),
);

const apply = (step: Step, value: number): number =>
    (((value * step.multiplier + step.addend) % MODULUS) + MODULUS) % MODULUS;

const schedule = (timing: Timing, run: () => void): void => {
    if (timing === "sync") {
        run();
        return;
    }

    if (timing === "microtask") {
        queueMicrotask(run);
        return;
    }

    setImmediate(run);
};

const nextMacrotask = () => new Promise<void>(resolve => setImmediate(resolve));

const drain = async (rounds: number): Promise<void> => {
    for (let round = 0; round < rounds; round++) {
        await nextMacrotask();
    }
};

const start = <T>(pipeline: TrampolinePipeline<T>, initial: T): Outcome<T> => {
    const outcome: Outcome<T> = { calls: 0, data: undefined, error: undefined };

    pipeline.filter<T>(initial, (data, error) => {
        outcome.calls += 1;
        outcome.data = data;
        outcome.error = error;
    });

    return outcome;
};

const numberPipeline = (steps: readonly Step[], invoked: number[]): TrampolinePipeline<number> => {
    const pipeline = new TrampolinePipeline<number>();

    steps.forEach((step, index) => {
        pipeline.pipe<number>((data, next) => {
            invoked.push(index);
            schedule(step.timing, () => next(apply(step, data)));
        });
    });

    return pipeline;
};

const failingPipeline = (steps: readonly Step[], failure: Failure, error: Error, invoked: number[]) => {
    const pipeline = new TrampolinePipeline<number>();

    steps.forEach((step, index) => {
        pipeline.pipe<number>((data, next) => {
            invoked.push(index);

            if (index !== failure.index) {
                schedule(step.timing, () => next(apply(step, data)));
                return;
            }

            if (failure.mode === "thrown") {
                throw error;
            }

            schedule(failure.timing, () => next(data, error));
        });
    });

    return pipeline;
};

const taggedPipeline = (steps: readonly Step[], error: Error): TrampolinePipeline<Tagged> => {
    const pipeline = new TrampolinePipeline<Tagged>();

    steps.forEach((step, index) => {
        pipeline.pipe<Tagged>((data, next) => {
            const failing = data.failAt === index;

            schedule(step.timing, () => {
                if (failing) {
                    next(data, error);
                    return;
                }

                next({ failAt: data.failAt, value: apply(step, data.value) });
            });
        });
    });

    return pipeline;
};

const indices = (count: number): number[] => Array.from({ length: count }, (_, index) => index);

const DEEP_CHAIN_MS_PER_RUN = 200;

const stackDepth = (): number => (new Error().stack ?? "").split("\n").length;

describe("TrampolinePipeline properties", () => {
    const originalStackTraceLimit = Error.stackTraceLimit;

    afterEach(() => {
        Error.stackTraceLimit = originalStackTraceLimit;
    });

    it("gives the same result as a plain loop for any chain of sync and async steps", async () => {
        await fc.assert(
            fc.asyncProperty(chainArbitrary, fc.integer({ min: 0, max: MODULUS - 1 }), async (steps, initial) => {
                const invoked: number[] = [];
                const outcome = start(numberPipeline(steps, invoked), initial);

                await drain(steps.length + 2);

                expect(outcome).toEqual({
                    calls: 1,
                    data: steps.reduce((value, step) => apply(step, value), initial),
                    error: undefined,
                });
                expect(invoked).toEqual(indices(steps.length));
            }),
        );
    });

    it("gives the same result when one instance runs the same chain twice", async () => {
        await fc.assert(
            fc.asyncProperty(chainArbitrary, fc.integer({ min: 0, max: MODULUS - 1 }), async (steps, initial) => {
                const pipeline = numberPipeline(steps, []);

                const first = start(pipeline, initial);
                await drain(steps.length + 2);
                const second = start(pipeline, initial);
                await drain(steps.length + 2);

                expect(second).toEqual(first);
            }),
        );
    });

    it("reports a failing step to done exactly once and runs no later step", async () => {
        await fc.assert(
            fc.asyncProperty(failingChainArbitrary, async ({ steps, failure }) => {
                const error = new Error(`step ${failure.index} failed`);
                const invoked: number[] = [];
                const outcome = start(failingPipeline(steps, failure, error, invoked), 0);

                await drain(steps.length + 2);

                expect({ calls: outcome.calls, error: outcome.error }).toEqual({ calls: 1, error });
                expect(invoked).toEqual(indices(failure.index + 1));
            }),
        );
    });

    it("keeps overlapping runs on one instance independent when one of them fails", async () => {
        const overlapArbitrary = fc.array(stepArbitrary, { minLength: 1, maxLength: 20 }).chain(steps =>
            fc.record({ steps: fc.constant(steps), failAt: fc.integer({ min: 0, max: steps.length - 1 }) }),
        );

        await fc.assert(
            fc.asyncProperty(overlapArbitrary, async ({ steps, failAt }) => {
                const error = new Error(`run failed at ${failAt}`);
                const pipeline = taggedPipeline(steps, error);

                const failing = start(pipeline, { failAt, value: 1 });
                const passing = start(pipeline, { failAt: -1, value: 1 });

                await drain(steps.length * 2 + 2);

                expect({ calls: failing.calls, error: failing.error }).toEqual({ calls: 1, error });
                expect(passing).toEqual({
                    calls: 1,
                    data: { failAt: -1, value: steps.reduce((value, step) => apply(step, value), 1) },
                    error: undefined,
                });
            }),
        );
    });

    it("runs deep chains without overflowing the stack", async () => {
        const deepArbitrary = fc.integer({ min: 10_000, max: 40_000 }).chain(length =>
            fc.record({
                length: fc.constant(length),
                asyncSteps: fc.uniqueArray(fc.integer({ min: 0, max: length - 1 }), { maxLength: 4 }),
                timing: fc.constantFrom<Timing>("microtask", "macrotask"),
            }),
        );

        await fc.assert(
            fc.asyncProperty(deepArbitrary, async ({ length, asyncSteps, timing }) => {
                const asynchronous = new Set(asyncSteps);
                const pipeline = new TrampolinePipeline<number>();

                for (let index = 0; index < length; index++) {
                    const stepTiming = asynchronous.has(index) ? timing : "sync";
                    pipeline.pipe<number>((data, next) => schedule(stepTiming, () => next(data + 1)));
                }

                const outcome = start(pipeline, 0);

                await drain(asynchronous.size + 2);

                expect(outcome).toEqual({ calls: 1, data: length, error: undefined });
            }),
        );
    }, (fc.readConfigureGlobal().numRuns ?? 100) * DEEP_CHAIN_MS_PER_RUN);

    it("keeps the stack depth constant across a synchronous chain", () => {
        Error.stackTraceLimit = Infinity;

        const sampledArbitrary = fc.integer({ min: 2, max: 5_000 }).chain(length =>
            fc.record({ length: fc.constant(length), middle: fc.integer({ min: 1, max: length - 1 }) }),
        );

        fc.assert(
            fc.property(sampledArbitrary, ({ length, middle }) => {
                const sampled = new Set([0, middle, length - 1]);
                const depths = new Set<number>();
                const pipeline = new TrampolinePipeline<number>();

                for (let index = 0; index < length; index++) {
                    const measured = sampled.has(index);
                    pipeline.pipe<number>((data, next) => {
                        if (measured) {
                            depths.add(stackDepth());
                        }
                        next(data);
                    });
                }

                start(pipeline, 0);

                expect(depths.size).toBe(1);
            }),
        );
    });
});
