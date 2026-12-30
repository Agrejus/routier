import { describe, expect, it } from "@jest/globals";
import { fuzzingOptions, parseFuzzArgs, workDirectoryFor } from "./fuzzOptions";
import { FuzzTarget } from "./targets";

const target = (name: string): FuzzTarget => ({
    name,
    includes: [`core/src/${name}/`],
    maxLength: 512,
    seeds: () => [],
    load: async () => () => undefined,
});

const TARGETS = [target("alpha"), target("beta")];

describe("parseFuzzArgs", () => {

    it("fuzzes the named target for a minute by default", () => {
        expect(parseFuzzArgs(["beta"], TARGETS)).toEqual({ target: TARGETS[1], seconds: 60 });
    });

    it.each([
        [["--seconds", "15", "alpha"]],
        [["alpha", "--seconds", "15"]],
    ])("reads --seconds wherever it appears: %j", (args) => {
        expect(parseFuzzArgs(args, TARGETS)).toEqual({ target: TARGETS[0], seconds: 15 });
    });

    it.each(["0", "-5", "1.5", "soon"])("refuses --seconds %s", (value) => {
        expect(() => parseFuzzArgs(["alpha", "--seconds", value], TARGETS)).toThrow(`--seconds must be a positive whole number, got ${value}`);
    });

    it("refuses --seconds with no value", () => {
        expect(() => parseFuzzArgs(["alpha", "--seconds"], TARGETS)).toThrow("--seconds must be a positive whole number, got undefined");
    });

    it.each([
        [[], "name exactly one fuzz target (alpha, beta), got []"],
        [["alpha", "beta"], "name exactly one fuzz target (alpha, beta), got [alpha, beta]"],
        [["gamma"], "name exactly one fuzz target (alpha, beta), got [gamma]"],
        [["--verbose"], "name exactly one fuzz target (alpha, beta), got []"],
    ])("refuses the target list %j", (args, message) => {
        expect(() => parseFuzzArgs(args, TARGETS)).toThrow(message);
    });
});

describe("fuzzingOptions", () => {

    it("keeps each target's corpus and findings in its own directory under the root", () => {
        expect(workDirectoryFor("/work", TARGETS[0])).toEqual({ corpus: "/work/alpha/corpus", findings: "/work/alpha/findings" });
    });

    it("runs synchronously over the target's sources, bounded in time and input length", () => {
        expect(fuzzingOptions({ target: TARGETS[1], seconds: 30 }, "/work")).toEqual({
            fuzzTarget: "beta",
            includes: ["core/src/beta/"],
            sync: true,
            timeout: 5000,
            fuzzerOptions: ["/work/beta/corpus", "-max_total_time=30", "-max_len=512", "-artifact_prefix=/work/beta/findings/"],
        });
    });
});
