import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { configFileFor, modelJobs, runTlc } from "./tlc";

const fixtures = join(__dirname, "fixtures");
const counterJob = { directory: join(fixtures, "Counter"), module: "Counter.tla", config: "MC_small.cfg" };
const META_DIR_OF_ARGS = 'while [ "$#" -gt 0 ]; do if [ "$1" = "-metadir" ]; then meta="$2"; fi; shift; done';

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

describe("runTlc with a stand-in java", () => {
    let scripts = "";

    const standIn = async (name: string, body: string) => {
        const path = join(scripts, name);
        await writeFile(path, `#!/bin/sh\n${body}\n`);
        await chmod(path, 0o755);
        return { java: path, tlaToolsJar: "unused.jar" };
    };

    beforeAll(async () => {
        scripts = await mkdtemp(join(tmpdir(), "routier-tlc-stand-in-"));
    });

    afterAll(async () => {
        await rm(scripts, { recursive: true, force: true });
    });

    it("keeps everything TLC writes to stdout and stderr", async () => {
        const tools = await standIn("both.sh", "printf 'out\\n'; printf 'err\\n' >&2");

        const result = await runTlc(counterJob, tools);

        expect(result.output.split("\n").sort()).toEqual(["", "err", "out"]);
    });

    it("gives TLC its own metadata directory and removes it afterwards", async () => {
        const tools = await standIn("meta.sh", `${META_DIR_OF_ARGS}; printf '%s' "$meta"`);

        const { output } = await runTlc(counterJob, tools);

        expect([basename(output).startsWith("routier-tlc-"), existsSync(output)]).toEqual([true, false]);
    });

    it("tolerates TLC cleaning up its metadata directory itself", async () => {
        const tools = await standIn("cleanup.sh", `${META_DIR_OF_ARGS}; case "\${meta##*/}" in routier-tlc-*) rm -rf "$meta";; esac; printf 'cleaned'`);

        expect((await runTlc(counterJob, tools)).output).toBe("cleaned");
    });

    it("rejects when java cannot be started", async () => {
        await expect(runTlc(counterJob, { java: join(scripts, "missing-java"), tlaToolsJar: "unused.jar" })).rejects.toThrow("ENOENT");
    });
});
