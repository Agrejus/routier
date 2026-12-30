import { copyFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTlc, type TlcResult } from "../tlc";
import type { FormalTools } from "../tools";
import { tla, tlaModule, type TlaValue } from "./tlaValue";

export type TraceCheck = {
    readonly modelDirectory: string;
    readonly traceModule: string;
    readonly dataModule: string;
    readonly config: string;
    readonly traces: readonly TlaValue[];
};

export const checkTraces = async (check: TraceCheck, tools?: FormalTools): Promise<TlcResult> => {
    if (check.traces.length === 0) {
        throw new Error("no traces to check");
    }
    const directory = await mkdtemp(join(tmpdir(), "routier-trace-"));
    try {
        const files = (await readdir(check.modelDirectory)).filter(name => name.endsWith(".tla") || name === check.config);
        await Promise.all(files.map(name => copyFile(join(check.modelDirectory, name), join(directory, name))));
        await writeFile(join(directory, `${check.dataModule}.tla`), tlaModule(check.dataModule, ["Integers"], { Traces: tla.seq(check.traces) }));
        return await runTlc({ directory, module: `${check.traceModule}.tla`, config: check.config }, tools);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
};
