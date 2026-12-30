import { describe, expect, it } from "@jest/globals";
import { createActor } from "xstate";
import { chartProblems, eventsOf, machineOf, transitionKey, transitionsFrom } from "./chart";
import { doorChart } from "./fixtures";

describe("eventsOf", () => {
    it("lists each event once, in first-use order", () => {
        expect(eventsOf(doorChart)).toEqual(["OPEN", "CLOSE", "LOCK", "UNLOCK", "KICK"]);
    });
});

describe("transitionsFrom", () => {
    it("keeps only the transitions leaving the state", () => {
        expect(transitionsFrom(doorChart, "open")).toEqual([["open", "CLOSE", "closed"], ["open", "OPEN", "open"]]);
    });

    it("is empty for a state with no way out", () => {
        expect(transitionsFrom(doorChart, "broken")).toEqual([]);
    });
});

describe("transitionKey", () => {
    it("names the source, event and target", () => {
        expect(transitionKey(["closed", "OPEN", "open"])).toBe("closed -OPEN-> open");
    });
});

describe("chartProblems", () => {
    it("finds nothing wrong with a well-formed chart", () => {
        expect(chartProblems(doorChart)).toEqual([]);
    });

    it("reports a state used but not listed", () => {
        const chart = { ...doorChart, transitions: [...doorChart.transitions, ["open", "SLAM", "shut"] as const] };
        expect(chartProblems(chart)).toEqual(["door: shut is not a listed state"]);
    });

    it("reports an unlisted initial state once", () => {
        expect(chartProblems({ ...doorChart, initial: "ajar", transitions: [] })).toEqual(["door: ajar is not a listed state"]);
    });

    it("reports an event with two targets from one state", () => {
        const chart = { ...doorChart, transitions: [...doorChart.transitions, ["closed", "OPEN", "broken"] as const] };
        expect(chartProblems(chart)).toEqual(["door: closed on OPEN has more than one target"]);
    });
});

describe("machineOf", () => {
    const run = (events: readonly string[]) => {
        const actor = createActor(machineOf(doorChart)).start();
        for (const type of events) {
            actor.send({ type });
        }
        const value = actor.getSnapshot().value;
        actor.stop();
        return value;
    };

    it("starts in the initial state", () => {
        expect(run([])).toBe("closed");
    });

    it("follows each transition", () => {
        expect(run(["LOCK", "KICK"])).toBe("broken");
    });

    it("ignores an event the state does not handle", () => {
        expect(run(["CLOSE"])).toBe("closed");
    });

    it("keeps a self transition in place", () => {
        expect(run(["OPEN", "OPEN"])).toBe("open");
    });
});
