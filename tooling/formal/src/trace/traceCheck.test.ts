import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { checkTraces } from "./traceCheck";
import { tla } from "./tlaValue";

const step = (action: "Up" | "Down", count: number) => tla.record({ action: tla.str(action), count: tla.int(count) });

const check = (traces: Parameters<typeof checkTraces>[0]["traces"]) =>
    checkTraces({ modelDirectory: join(__dirname, "fixtures", "Steps"), traceModule: "StepsTrace", dataModule: "StepsTraceData", config: "Trace.cfg", traces });

describe("checkTraces", () => {
    it("accepts traces the model allows", async () => {
        const result = await check([tla.seq([step("Up", 1), step("Up", 2), step("Down", 1)]), tla.seq([])]);

        expect(result.verdict.kind).toBe("passed");
    }, 120000);

    it("reports a trace the model cannot follow as a deadlock", async () => {
        const result = await check([tla.seq([step("Up", 1)]), tla.seq([step("Down", -1)])]);

        expect(result.verdict).toMatchObject({ kind: "violated", property: "Error: Deadlock reached." });
    }, 120000);

    it("reports a step whose observed state disagrees with the model", async () => {
        const result = await check([tla.seq([step("Up", 2)])]);

        expect(result.verdict.kind).toBe("violated");
    }, 120000);

    it("refuses to run without a trace", async () => {
        await expect(check([])).rejects.toThrow("no traces to check");
    });
});

describe("checkTraces with a stand-in java", () => {
    let scratch = "";

    const standIn = async (body: string) => {
        const java = join(scratch, "java.sh");
        await writeFile(java, `#!/bin/sh\n${body}\n`);
        await chmod(java, 0o755);
        return { java, tlaToolsJar: "unused.jar" };
    };

    const checkWith = async (body: string) => {
        const model = join(scratch, "model");
        await mkdir(model, { recursive: true });
        await Promise.all(["Model.tla", "Trace.cfg", "Other.cfg", "notes.txt"].map(name => writeFile(join(model, name), name)));
        return checkTraces({ modelDirectory: model, traceModule: "Model", dataModule: "Data", config: "Trace.cfg", traces: [tla.seq([])] }, await standIn(body));
    };

    beforeAll(async () => {
        scratch = await mkdtemp(join(tmpdir(), "routier-trace-stand-in-"));
    });

    afterAll(async () => {
        await rm(scratch, { recursive: true, force: true });
    });

    it("runs TLC in a scratch directory holding the modules, the config and the trace data", async () => {
        const [directory = "", ...files] = (await checkWith("pwd; ls")).output.trim().split("\n");

        expect([basename(directory).startsWith("routier-trace-"), files]).toEqual([true, ["Data.tla", "Model.tla", "Trace.cfg"]]);
    });

    it("removes the scratch directory afterwards", async () => {
        const directory = (await checkWith("pwd")).output.trim();

        expect(existsSync(directory)).toBe(false);
    });

    it("tolerates the scratch directory being gone already", async () => {
        expect((await checkWith('case "${PWD##*/}" in routier-trace-*) rm -rf "$PWD";; esac; printf gone')).output).toBe("gone");
    });
});
