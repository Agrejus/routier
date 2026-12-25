import { describe, expect, it } from "@jest/globals";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fuzzDecoder } from "./decoderTarget";
import { fuzzExpression } from "./expressionTarget";
import { parseFuzzArgs } from "./fuzzOptions";
import { FUZZ_TARGETS, type FuzzFunction } from "./targets";

const repoRoot = join(__dirname, "..", "..", "..");

const cases: readonly (readonly [string, FuzzFunction, string])[] = [
    ["expression", fuzzExpression, "core/src/expressions/"],
    ["decoder", fuzzDecoder, "core/src/transfer/"],
];

describe("FUZZ_TARGETS", () => {
    it.each(cases)("chooses the %s target by name and loads its fuzz function", async (name, fuzz) => {
        expect(await parseFuzzArgs([name], FUZZ_TARGETS).target.load()).toBe(fuzz);
    });

    it.each(cases)("instruments only the source directory the %s target exercises", (name, _fuzz, include) => {
        const target = parseFuzzArgs([name], FUZZ_TARGETS).target;

        expect([target.includes, existsSync(join(repoRoot, include))]).toEqual([[include], true]);
    });
});
