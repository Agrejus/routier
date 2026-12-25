import { describe, expect, it } from "@jest/globals";
import { parseTlcOutput } from "./tlcOutput";

const passing = [
    "Model checking completed. No error has been found.",
    "  Estimates of the probability that TLC did not check all reachable states",
    "42 states generated, 17 distinct states found, 0 states left on queue.",
].join("\n");

const invariantViolation = [
    "Error: Invariant NoStaleEntry is violated.",
    "Error: The behavior up to this point is:",
    "State 1: <Initial predicate>",
    "cache = {}",
    "",
    "State 2: <ReadStart line 10>",
    "cache = {}",
    "9 states generated, 8 distinct states found, 1 states left on queue.",
].join("\n");

describe("parseTlcOutput", () => {
    it("reports a pass with the distinct state count", () => {
        expect(parseTlcOutput(passing)).toEqual({ kind: "passed", distinctStates: 17 });
    });

    it("reads a state count with thousands separators", () => {
        expect(parseTlcOutput("Model checking completed. No error has been found.\n1,093,528 distinct states found")).toEqual({ kind: "passed", distinctStates: 1093528 });
    });

    it("reads the final state count, not a progress line", () => {
        const output = ["Progress(3) at 2026-12-11: 90 states generated, 55 distinct states found", "Model checking completed. No error has been found.", "300 states generated, 214,126 distinct states found, 0 states left on queue."].join("\n");
        expect(parseTlcOutput(output)).toEqual({ kind: "passed", distinctStates: 214126 });
    });

    it("reports zero states when the count line is missing", () => {
        expect(parseTlcOutput("Model checking completed. No error has been found.")).toEqual({ kind: "passed", distinctStates: 0 });
    });

    it("names the violated invariant and keeps the trace without blank lines", () => {
        expect(parseTlcOutput(invariantViolation)).toEqual({
            kind: "violated",
            property: "NoStaleEntry",
            trace: ["State 1: <Initial predicate>", "cache = {}", "State 2: <ReadStart line 10>", "cache = {}"],
        });
    });

    it.each([
        ["Error: Temporal properties were violated.", "Error: Temporal properties were violated."],
        ["Error: Action property VersionGrows of the next-state relation is violated.", "VersionGrows"],
        ["Error: Action property VersionGrows is violated.", "VersionGrows"],
        ["Error: Deadlock reached.", "Error: Deadlock reached."],
        ["Error: Assumption SmallModel is false.", "SmallModel"],
    ])("recognises %s", (line, property) => {
        expect(parseTlcOutput(line)).toEqual({ kind: "violated", property, trace: [] });
    });

    it("keeps the trace to the end of output when no summary follows", () => {
        const output = ["Error: Invariant Safe is violated.", "Error: The behavior up to this point is:", "State 1: x = 1"].join("\n");
        expect(parseTlcOutput(output)).toEqual({ kind: "violated", property: "Safe", trace: ["State 1: x = 1"] });
    });

    it("reports a parse error as a failure", () => {
        expect(parseTlcOutput("***Parse Error***\nsomething")).toEqual({ kind: "failed", reason: "***Parse Error***" });
    });

    it("reports silence as a failure", () => {
        expect(parseTlcOutput("")).toEqual({ kind: "failed", reason: "TLC ended without a verdict" });
    });

    it("reads a trace from output with Windows line endings", () => {
        const output = ["Error: Invariant Safe is violated.", "Error: The behavior up to this point is:", "State 1: x = 1", "", "12 states generated"].join("\r\n");
        expect(parseTlcOutput(output)).toEqual({ kind: "violated", property: "Safe", trace: ["State 1: x = 1\r"] });
    });

    it("reads a trace that opens the output", () => {
        const output = ["Error: The behavior up to this point is:", "State 1: x = 1", "2 states generated", "Error: Invariant Safe is violated."].join("\n");
        expect(parseTlcOutput(output)).toEqual({ kind: "violated", property: "Safe", trace: ["State 1: x = 1"] });
    });

    it("ends the trace at the summary that follows it, not one printed before it", () => {
        const output = ["3 states generated", "Error: Invariant Safe is violated.", "Error: The behavior up to this point is:", "State 1: x = 1"].join("\n");
        expect(parseTlcOutput(output)).toEqual({ kind: "violated", property: "Safe", trace: ["State 1: x = 1"] });
    });

    it("keeps a trace line that mentions generated states mid-line", () => {
        const output = ["Error: Invariant Safe is violated.", "Error: The behavior up to this point is:", "msg = \"2 states generated\"", "19 states generated"].join("\n");
        expect(parseTlcOutput(output)).toEqual({ kind: "violated", property: "Safe", trace: ["msg = \"2 states generated\""] });
    });

    it("reports the first error line as the failure reason", () => {
        expect(parseTlcOutput("Starting\nError: Missing module Foo\nmore")).toEqual({ kind: "failed", reason: "Error: Missing module Foo" });
    });
});
