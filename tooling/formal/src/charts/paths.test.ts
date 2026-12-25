import { describe, expect, it } from "@jest/globals";
import { chartPaths, describePath, shortestPathsTo, uncoveredTransitions, unreachableStates } from "./paths";
import { defineChart } from "./chart";
import { doorChart, islandChart } from "./fixtures";

const twoWayChart = defineChart({
    id: "two-way",
    title: "Two way",
    code: "tooling/formal/src/charts/paths.test.ts",
    initial: "idle",
    states: ["idle", "busy", "done"],
    transitions: [
        ["done", "PING", "idle"],
        ["idle", "POKE", "busy"],
        ["idle", "PING", "busy"],
        ["busy", "FINISH", "done"],
    ],
});

describe("shortestPathsTo", () => {
    it("reaches the initial state with no steps", () => {
        expect(shortestPathsTo(doorChart).get("closed")).toEqual([]);
    });

    it("takes the fewest transitions to each state", () => {
        expect(shortestPathsTo(doorChart).get("broken")).toEqual([["closed", "LOCK", "locked"], ["locked", "KICK", "broken"]]);
    });

    it("keeps the event the shortest path took when two events lead to the same state", () => {
        expect(shortestPathsTo(twoWayChart).get("busy")).toEqual([["idle", "PING", "busy"]]);
    });

    it("has no path to a state nothing leads to", () => {
        expect(shortestPathsTo(islandChart).has("island")).toBe(false);
    });
});

describe("chartPaths", () => {
    it("extends the shortest path to each transition with every transition that can follow it", () => {
        expect(chartPaths(doorChart).map(path => describePath(doorChart.initial, path))).toEqual([
            "closed -OPEN-> open -CLOSE-> closed -OPEN-> open",
            "closed -OPEN-> open -CLOSE-> closed -LOCK-> locked",
            "closed -LOCK-> locked -KICK-> broken",
            "closed -LOCK-> locked -UNLOCK-> closed -OPEN-> open",
            "closed -LOCK-> locked -UNLOCK-> closed -LOCK-> locked",
            "closed -OPEN-> open -OPEN-> open -CLOSE-> closed",
            "closed -OPEN-> open -OPEN-> open -OPEN-> open",
        ]);
    });

    it("takes every pair of consecutive transitions somewhere", () => {
        const described = chartPaths(doorChart).map(path => describePath(doorChart.initial, path));
        const pairs = doorChart.transitions.flatMap(([source, first, middle]) =>
            doorChart.transitions.filter(([from]) => from === middle).map(([, second, target]) => `${source} -${first}-> ${middle} -${second}-> ${target}`));

        expect(pairs.filter(pair => !described.some(path => path.includes(pair)))).toEqual([]);
    });

    it("covers every transition of a fully reachable chart", () => {
        expect(uncoveredTransitions(doorChart, chartPaths(doorChart))).toEqual([]);
    });

    it("leaves out transitions from a state it cannot reach", () => {
        expect(uncoveredTransitions(islandChart, chartPaths(islandChart))).toEqual(["island -SWIM-> sea"]);
    });
});

describe("uncoveredTransitions", () => {
    it("lists every transition when there are no paths", () => {
        expect(uncoveredTransitions(islandChart, [])).toEqual(["shore -SWIM-> sea", "sea -SWIM-> shore", "island -SWIM-> sea"]);
    });
});

describe("unreachableStates", () => {
    it("is empty when every state can be reached", () => {
        expect(unreachableStates(doorChart)).toEqual([]);
    });

    it("names a state nothing leads to", () => {
        expect(unreachableStates(islandChart)).toEqual(["island"]);
    });
});

describe("describePath", () => {
    it("names only the initial state for an empty path", () => {
        expect(describePath("closed", [])).toBe("closed");
    });
});
