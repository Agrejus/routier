import { join } from "node:path";
import { ensureFormalTools } from "./tools";
import { modelJobs, runTlc, type ModelSize, type TlcResult } from "./tlc";

export type CliOptions = {
    readonly size: ModelSize;
    readonly models: readonly string[];
};

export const parseCliArgs = (args: readonly string[]): CliOptions => {
    const sizeIndex = args.indexOf("--size");
    const sizeValue = sizeIndex < 0 ? "small" : args[sizeIndex + 1];
    if (sizeValue !== "small" && sizeValue !== "large") {
        throw new Error(`--size must be small or large, got ${String(sizeValue)}`);
    }
    const models = args.filter((arg, index) => !arg.startsWith("--") && (sizeIndex < 0 || index !== sizeIndex + 1));
    return { size: sizeValue, models };
};

export const describeResult = (result: TlcResult): string => {
    const name = result.job.directory.split("/").pop() ?? result.job.directory;
    const verdict = result.verdict;
    switch (verdict.kind) {
        case "passed":
            return `PASS ${name} (${verdict.distinctStates} distinct states)`;
        case "violated":
            return [`FAIL ${name}: ${verdict.property} violated`, ...verdict.trace].join("\n");
        case "failed":
            return [`ERROR ${name}: ${verdict.reason}`, result.output].join("\n");
    }
};

const main = async (): Promise<void> => {
    const options = parseCliArgs(process.argv.slice(2));
    const tools = await ensureFormalTools();
    const jobs = await modelJobs(join(__dirname, "..", "tla"), options.size, options.models);
    if (jobs.length === 0) {
        throw new Error("no TLA+ models matched");
    }
    const results: TlcResult[] = [];
    for (const job of jobs) {
        const result = await runTlc(job, tools);
        console.log(describeResult(result));
        results.push(result);
    }
    if (results.some(result => result.verdict.kind !== "passed")) {
        process.exitCode = 1;
    }
};

if (require.main === module) {
    main().catch((error: Error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
