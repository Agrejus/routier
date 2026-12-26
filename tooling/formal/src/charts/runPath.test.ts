import { describe, expect, it } from "@jest/globals";
import { runPath, type ChartAdapter } from "./runPath";
import type { EventOf, StateOf } from "./chart";
import { doorChart } from "./fixtures";

type DoorAdapter = ChartAdapter<StateOf<typeof doorChart>, EventOf<typeof doorChart>, string[]>;

const recording = (failOn: string | null = null) => {
    const runs: string[][] = [];
    const step = (name: string) => (calls: string[]) => {
        calls.push(name);
        if (name === failOn) {
            throw new Error(`refused ${name}`);
        }
    };

    const adapter: DoorAdapter = {
        start: () => {
            const calls = ["start"];
            runs.push(calls);
            return calls;
        },
        stop: calls => {
            calls.push("stop");
        },
        events: { OPEN: step("OPEN"), CLOSE: step("CLOSE"), LOCK: step("LOCK"), UNLOCK: step("UNLOCK"), KICK: step("KICK") },
        states: { closed: step("closed"), open: step("open"), locked: step("locked"), broken: step("broken") },
    };

    return { adapter, runs };
};

describe("runPath", () => {
    it("checks the initial state, then fires each event and checks where it lands", async () => {
        const { adapter, runs } = recording();
        await runPath(doorChart, adapter, [["closed", "LOCK", "locked"], ["locked", "KICK", "broken"]]);

        expect(runs).toEqual([["start", "closed", "LOCK", "locked", "KICK", "broken", "stop"]]);
    });

    it("names the event that threw", async () => {
        await expect(runPath(doorChart, recording("KICK").adapter, [["closed", "LOCK", "locked"], ["locked", "KICK", "broken"]]))
            .rejects.toThrow("KICK from locked: refused KICK");
    });

    it("names the state check that failed and the move that led there", async () => {
        await expect(runPath(doorChart, recording("locked").adapter, [["closed", "LOCK", "locked"]]))
            .rejects.toThrow("in locked after closed -LOCK->: refused locked");
    });

    it("names a failed check of the initial state", async () => {
        await expect(runPath(doorChart, recording("closed").adapter, [])).rejects.toThrow("in closed at start: refused closed");
    });

    it("keeps the original error as the cause", async () => {
        const failure = await runPath(doorChart, recording("closed").adapter, []).catch((error: Error) => error);
        expect(failure).toMatchObject({ cause: new Error("refused closed") });
    });

    it("reports a thrown non-error as text", async () => {
        const { adapter } = recording();
        const throwing: DoorAdapter = { ...adapter, states: { ...adapter.states, closed: () => Promise.reject("plain text") } };
        await expect(runPath(doorChart, throwing, [])).rejects.toThrow("in closed at start: plain text");
    });

    it("stops the subject even when a step fails", async () => {
        const { adapter, runs } = recording("OPEN");
        await runPath(doorChart, adapter, [["closed", "OPEN", "open"]]).catch(() => undefined);

        expect(runs).toEqual([["start", "closed", "OPEN", "stop"]]);
    });
});
