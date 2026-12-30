import { describe, expect, it } from "@jest/globals";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chartCatalog } from "../../charts/catalog";
import { chartProblems } from "./chart";
import { mermaidBlock } from "./mermaid";
import { chartPaths, uncoveredTransitions, unreachableStates } from "./paths";

const repoRoot = join(__dirname, "..", "..", "..", "..");
const docsPage = join(repoRoot, "docs", "concepts", "lifecycle-charts.md");

describe.each(chartCatalog.map(chart => [chart.id, chart] as const))("the %s chart", (_, chart) => {
    it("names only listed states and gives each event one target per state", () => {
        expect(chartProblems(chart)).toEqual([]);
    });

    it("reaches every state from the initial one", () => {
        expect(unreachableStates(chart)).toEqual([]);
    });

    it("takes every transition in at least one generated path", () => {
        expect(uncoveredTransitions(chart, chartPaths(chart))).toEqual([]);
    });

    it("points at code that exists", () => {
        expect(existsSync(join(repoRoot, chart.code))).toBe(true);
    });

    it("is drawn in the docs exactly as the tests run it", () => {
        expect(readFileSync(docsPage, "utf8")).toContain(mermaidBlock(chart));
    });
});

describe("the chart catalog", () => {
    it("gives every chart its own id", () => {
        expect(new Set(chartCatalog.map(chart => chart.id)).size).toBe(chartCatalog.length);
    });
});
