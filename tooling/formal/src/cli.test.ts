import { describe, expect, it } from "@jest/globals";
import { describeResult, parseCliArgs } from "./cli";
import type { TlcResult } from "./tlc";

const job = { directory: "/models/Cache", module: "Cache.tla", config: "MC_small.cfg" };

describe("parseCliArgs", () => {
    it("defaults to the small size and every model", () => {
        expect(parseCliArgs([])).toEqual({ size: "small", models: [] });
    });

    it("reads the size and the named models", () => {
        expect(parseCliArgs(["Cache", "--size", "large", "Queue"])).toEqual({ size: "large", models: ["Cache", "Queue"] });
    });

    it("reads a size given first", () => {
        expect(parseCliArgs(["--size", "large", "Cache"])).toEqual({ size: "large", models: ["Cache"] });
    });

    it("keeps a model named first when no size is given", () => {
        expect(parseCliArgs(["Cache"])).toEqual({ size: "small", models: ["Cache"] });
    });

    it.each([[["--size", "huge"]], [["--size"]]])("rejects %j", args => {
        expect(() => parseCliArgs(args)).toThrow("--size must be small or large");
    });
});

describe("describeResult", () => {
    it("prints a pass", () => {
        const result: TlcResult = { job, verdict: { kind: "passed", distinctStates: 5 }, output: "" };
        expect(describeResult(result)).toBe("PASS Cache (5 distinct states)");
    });

    it("prints a violation with its trace", () => {
        const result: TlcResult = { job, verdict: { kind: "violated", property: "Safe", trace: ["State 1", "x = 1"] }, output: "" };
        expect(describeResult(result)).toBe("FAIL Cache: Safe violated\nState 1\nx = 1");
    });

    it("prints a failure with the raw output", () => {
        const result: TlcResult = { job, verdict: { kind: "failed", reason: "boom" }, output: "raw" };
        expect(describeResult(result)).toBe("ERROR Cache: boom\nraw");
    });
});
