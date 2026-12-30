import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { linearize, type Operation, type SequentialModel } from "./linearizability";

type RegisterInput = { readonly kind: "write"; readonly value: number } | { readonly kind: "read" };
type RegisterOutput = number | "ok";
type RegisterOperation = Operation<RegisterInput, RegisterOutput>;

const countingRegister = (): { model: SequentialModel<number, RegisterInput, RegisterOutput>; applied: () => number } => {
    let applied = 0;
    return {
        applied: () => applied,
        model: {
            initial: 0,
            apply: (state, input) => {
                applied++;
                return input.kind === "write" ? { state: input.value, output: "ok" } : { state, output: state };
            },
            matches: (expected, actual) => expected === actual,
            fingerprint: state => String(state),
        },
    };
};

const register = countingRegister().model;

const write = (value: number, invokedAt: number, answeredAt: number): RegisterOperation =>
    ({ input: { kind: "write", value }, output: "ok", invokedAt, answeredAt });

const read = (output: number, invokedAt: number, answeredAt: number): RegisterOperation =>
    ({ input: { kind: "read" }, output, invokedAt, answeredAt });

type PlannedStep = { readonly isWrite: boolean; readonly value: number; readonly effect: number; readonly answer: number };

const plannedStep = fc.record({
    isWrite: fc.boolean(),
    value: fc.integer({ min: 1, max: 3 }),
    effect: fc.integer({ min: 1, max: 5 }),
    answer: fc.integer({ min: 1, max: 5 }),
});

type Timed = { readonly step: PlannedStep; invokedAt: number; answeredAt: number; output: number };

const atomicHistory = (steps: readonly PlannedStep[]): RegisterOperation[] => {
    const timed: Timed[] = steps.map(step => ({ step, invokedAt: 0, answeredAt: 0, output: 0 }));
    const events = timed
        .flatMap((op, index) => [
            { at: index * 3, phase: 0, op },
            { at: index * 3 + op.step.effect, phase: 1, op },
            { at: index * 3 + op.step.effect + op.step.answer, phase: 2, op },
        ])
        .sort((a, b) => a.at - b.at || a.phase - b.phase);
    let value = 0;
    let clock = 0;
    for (const { phase, op } of events) {
        if (phase === 0) {
            op.invokedAt = clock++;
        } else if (phase === 1) {
            value = op.step.isWrite ? op.step.value : value;
            op.output = value;
        } else {
            op.answeredAt = clock++;
        }
    }
    return timed.map(op => op.step.isWrite ? write(op.step.value, op.invokedAt, op.answeredAt) : read(op.output, op.invokedAt, op.answeredAt));
};

describe("linearize", () => {
    it("accepts an empty history", () => {
        expect(linearize([], register)).toEqual({ kind: "linearizable", order: [] });
    });

    it("orders a read after the write it saw", () => {
        const history = [read(1, 2, 3), write(1, 0, 1)];

        expect(linearize(history, register)).toStrictEqual({ kind: "linearizable", order: [history[1], history[0]] });
    });

    it("rejects a read that misses a write answered before it started", () => {
        expect(linearize([write(1, 0, 1), read(0, 2, 3)], register)).toEqual({ kind: "not-linearizable" });
    });

    it.each([
        ["the old value", 0],
        ["the new value", 1],
    ])("accepts a read overlapping a write that returns %s", (_, seen) => {
        expect(linearize([write(1, 0, 3), read(seen, 1, 2)], register)).toMatchObject({ kind: "linearizable" });
    });

    it("treats operations that meet at one instant as overlapping", () => {
        const history = [write(1, 0, 1), read(0, 1, 2)];

        expect(linearize(history, register)).toStrictEqual({ kind: "linearizable", order: [history[1], history[0]] });
    });

    it("backtracks to find the order of two overlapping writes", () => {
        const history = [write(1, 0, 2), write(2, 1, 3), read(1, 4, 5)];

        expect(linearize(history, register)).toEqual({ kind: "linearizable", order: [history[1], history[0], history[2]] });
    });

    it("rejects a read of a value nobody wrote", () => {
        expect(linearize([write(1, 0, 2), write(2, 1, 3), read(3, 4, 5)], register)).toEqual({ kind: "not-linearizable" });
    });

    it("visits each set of remaining operations and state once", () => {
        const counted = countingRegister();
        const writes = Array.from({ length: 8 }, (_, index) => write(1, index, 20 + index));

        expect(linearize([...writes, read(5, 40, 41)], counted.model)).toEqual({ kind: "not-linearizable" });
        expect(counted.applied()).toBeLessThan(2000);
    });

    it("accepts every history of an atomic register", () => {
        fc.assert(fc.property(fc.array(plannedStep, { maxLength: 6 }), steps => {
            expect(linearize(atomicHistory(steps), register)).toMatchObject({ kind: "linearizable" });
        }));
    });
});
