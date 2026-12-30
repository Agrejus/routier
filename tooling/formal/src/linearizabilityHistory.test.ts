import { describe, expect, it } from "@jest/globals";
import { HistoryRecorder } from "./linearizabilityHistory";

describe("HistoryRecorder", () => {
    it("starts with no operations", () => {
        const recorder = new HistoryRecorder<string, number>();

        expect(recorder.history).toEqual([]);
        expect(recorder.answerCounts).toEqual([]);
    });

    it("stamps invocations and answers from one clock", () => {
        const recorder = new HistoryRecorder<string, number>();
        const first = recorder.invoke("a");
        const second = recorder.invoke("b");
        second(2);
        first(1);

        expect(recorder.history).toEqual([
            { input: "b", output: 2, invokedAt: 1, answeredAt: 2 },
            { input: "a", output: 1, invokedAt: 0, answeredAt: 3 },
        ]);
    });

    it("counts an operation that was never answered", () => {
        const recorder = new HistoryRecorder<string, number>();
        recorder.invoke("a");

        expect(recorder.answerCounts).toEqual([0]);
        expect(recorder.history).toEqual([]);
    });

    it("keeps the first answer and counts the repeats", () => {
        const recorder = new HistoryRecorder<string, number>();
        const answer = recorder.invoke("a");
        answer(1);
        answer(2);

        expect(recorder.history).toEqual([{ input: "a", output: 1, invokedAt: 0, answeredAt: 1 }]);
        expect(recorder.answerCounts).toEqual([2]);
    });
});
