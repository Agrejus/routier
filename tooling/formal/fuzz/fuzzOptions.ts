import { join } from "node:path";
import type { Options } from "@jazzer.js/core";
import type { FuzzTarget } from "./targets";

export type FuzzRequest = {
    readonly target: FuzzTarget;
    readonly seconds: number;
};

const DEFAULT_SECONDS = 60;
const INPUT_TIMEOUT_MS = 5000;

const parseSeconds = (value: string | undefined): number => {
    const seconds = Number(value);

    if (Number.isInteger(seconds) === false || seconds <= 0) {
        throw new Error(`--seconds must be a positive whole number, got ${String(value)}`);
    }

    return seconds;
};

export const parseFuzzArgs = (args: readonly string[], targets: readonly FuzzTarget[]): FuzzRequest => {
    const secondsIndex = args.indexOf("--seconds");
    const seconds = secondsIndex < 0 ? DEFAULT_SECONDS : parseSeconds(args[secondsIndex + 1]);
    const names = args.filter((arg, index) => arg.startsWith("--") === false && (secondsIndex < 0 || index !== secondsIndex + 1));
    const known = targets.map(target => target.name).join(", ");
    const target = names.length === 1 ? targets.find(candidate => candidate.name === names[0]) : undefined;

    if (target == null) {
        throw new Error(`name exactly one fuzz target (${known}), got [${names.join(", ")}]`);
    }

    return { target, seconds };
};

export const workDirectoryFor = (root: string, target: FuzzTarget) => ({
    corpus: join(root, target.name, "corpus"),
    findings: join(root, target.name, "findings"),
});

export const fuzzingOptions = (request: FuzzRequest, root: string): Partial<Options> => {
    const directories = workDirectoryFor(root, request.target);

    return {
        fuzzTarget: request.target.name,
        includes: [...request.target.includes],
        sync: true,
        timeout: INPUT_TIMEOUT_MS,
        fuzzerOptions: [
            directories.corpus,
            `-max_total_time=${request.seconds}`,
            `-max_len=${request.target.maxLength}`,
            `-artifact_prefix=${directories.findings}/`,
        ],
    };
};
