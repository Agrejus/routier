export type TlcVerdict =
    | { readonly kind: "passed"; readonly distinctStates: number }
    | { readonly kind: "violated"; readonly property: string; readonly trace: readonly string[] }
    | { readonly kind: "failed"; readonly reason: string };

const NO_ERROR = "Model checking completed. No error has been found.";
const DISTINCT_STATES = /([\d,]+) distinct states found/g;
const VIOLATIONS: readonly RegExp[] = [
    /Error: Invariant (\S+) is violated\./,
    /Error: Temporal properties were violated\./,
    /Error: Action property (\S+) (?:of the next-state relation )?is violated\./,
    /Error: Deadlock reached\./,
    /Error: Assumption (\S+) is false\./,
];

const violationIn = (output: string): string | null => {
    for (const pattern of VIOLATIONS) {
        const match = pattern.exec(output);
        if (match !== null) {
            return match[1] ?? match[0];
        }
    }
    return null;
};

const traceIn = (lines: readonly string[]): readonly string[] => {
    const start = lines.findIndex(line => line.startsWith("Error: The behavior up to this point is:"));
    if (start < 0) {
        return [];
    }
    const end = lines.findIndex((line, index) => index > start && /^\d+ states generated/.test(line));
    return lines.slice(start + 1, end < 0 ? lines.length : end).filter(line => line.trim().length > 0);
};

export const parseTlcOutput = (output: string): TlcVerdict => {
    const property = violationIn(output);
    if (property !== null) {
        return { kind: "violated", property, trace: traceIn(output.split("\n")) };
    }
    if (output.includes(NO_ERROR)) {
        const counts = [...output.matchAll(DISTINCT_STATES)].map(match => Number((match[1] ?? "0").replaceAll(",", "")));
        return { kind: "passed", distinctStates: counts.at(-1) ?? 0 };
    }
    const errorLine = output.split("\n").find(line => line.startsWith("Error") || line.includes("***"));
    return { kind: "failed", reason: errorLine ?? "TLC ended without a verdict" };
};
