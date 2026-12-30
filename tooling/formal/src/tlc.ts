import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureFormalTools, type FormalTools } from "./tools";
import { parseTlcOutput, type TlcVerdict } from "./tlcOutput";

export type ModelSize = "small" | "large";

export type TlcJob = {
    readonly directory: string;
    readonly module: string;
    readonly config: string;
};

export type TlcResult = {
    readonly job: TlcJob;
    readonly verdict: TlcVerdict;
    readonly output: string;
};

export const configFileFor = (size: ModelSize): string => `MC_${size}.cfg`;

export const modelJobs = async (root: string, size: ModelSize, only: readonly string[]): Promise<readonly TlcJob[]> => {
    const entries = await readdir(root, { withFileTypes: true });
    return entries
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name)
        .filter(name => only.length === 0 || only.includes(name))
        .sort()
        .map(name => ({ directory: join(root, name), module: `${name}.tla`, config: configFileFor(size) }))
        .filter(job => existsSync(join(job.directory, job.config)));
};

const collect = (tools: FormalTools, job: TlcJob, metaDir: string): Promise<string> =>
    new Promise((resolve, reject) => {
        const child = spawn(
            tools.java,
            ["-XX:+UseParallelGC", "-cp", tools.tlaToolsJar, "tlc2.TLC", "-workers", "auto", "-cleanup", "-metadir", metaDir, "-config", job.config, job.module],
            { cwd: job.directory },
        );
        const chunks: string[] = [];
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => chunks.push(chunk));
        child.stderr.setEncoding("utf8").on("data", (chunk: string) => chunks.push(chunk));
        child.on("error", reject);
        child.on("close", () => resolve(chunks.join("")));
    });

export const runTlc = async (job: TlcJob, tools?: FormalTools): Promise<TlcResult> => {
    const resolved = tools ?? (await ensureFormalTools());
    const metaDir = await mkdtemp(join(tmpdir(), "routier-tlc-"));
    try {
        const output = await collect(resolved, job, metaDir);
        return { job, verdict: parseTlcOutput(output), output };
    } finally {
        await rm(metaDir, { recursive: true, force: true });
    }
};
