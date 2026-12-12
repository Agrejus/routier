import { describe, expect, it } from "@jest/globals";
import { join } from "node:path";
import { configFileFor, modelJobs, runTlc } from "./tlc";

const fixtures = join(__dirname, "fixtures");

describe("configFileFor", () => {
    it("names the small config", () => {
        expect(configFileFor("small")).toBe("MC_small.cfg");
    });

    it("names the large config", () => {
        expect(configFileFor("large")).toBe("MC_large.cfg");
    });
});

describe("modelJobs", () => {
    it("lists every model directory that has the config, sorted", async () => {
        const jobs = await modelJobs(fixtures, "small", []);
        expect(jobs.map(job => job.module)).toEqual(["Broken.tla", "Counter.tla"]);
    });

    it("keeps only the named models", async () => {
        const jobs = await modelJobs(fixtures, "small", ["Counter"]);
        expect(jobs).toEqual([{ directory: join(fixtures, "Counter"), module: "Counter.tla", config: "MC_small.cfg" }]);
    });

    it("skips models without a config for the size", async () => {
        expect(await modelJobs(fixtures, "large", [])).toEqual([]);
    });
});

describe("runTlc", () => {
    it("passes a model whose invariant holds", async () => {
        const [job] = await modelJobs(fixtures, "small", ["Counter"]);
        const result = await runTlc(job ?? { directory: "", module: "", config: "" });
        expect(result.verdict).toEqual({ kind: "passed", distinctStates: 4 });
    }, 120000);

    it("reports the counterexample for a broken invariant", async () => {
        const [job] = await modelJobs(fixtures, "small", ["Broken"]);
        const result = await runTlc(job ?? { directory: "", module: "", config: "" });
        expect(result.verdict).toMatchObject({ kind: "violated", property: "StaysZero" });
    }, 120000);
});
