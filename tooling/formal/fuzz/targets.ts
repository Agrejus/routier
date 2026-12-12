import { decoderSeeds, expressionSeeds } from "./seeds";

export type FuzzFunction = (data: Buffer) => void;

export type FuzzTarget = {
    readonly name: string;
    readonly includes: readonly string[];
    readonly maxLength: number;
    readonly seeds: () => readonly Buffer[];
    readonly load: () => Promise<FuzzFunction>;
};

export const FUZZ_TARGETS: readonly FuzzTarget[] = [
    {
        name: "expression",
        includes: ["core/src/expressions/"],
        maxLength: 2048,
        seeds: expressionSeeds,
        load: async () => (await import("./expressionTarget")).fuzzExpression,
    },
    {
        name: "decoder",
        includes: ["core/src/transfer/"],
        maxLength: 4096,
        seeds: decoderSeeds,
        load: async () => (await import("./decoderTarget")).fuzzDecoder,
    },
];
