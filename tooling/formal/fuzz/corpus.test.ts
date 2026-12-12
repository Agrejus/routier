import { describe, expect, it } from "@jest/globals";
import { FUZZ_TARGETS, FuzzTarget } from "./targets";

const findingsOf = async (target: FuzzTarget): Promise<string[]> => {
    const fuzz = await target.load();

    return target.seeds().flatMap((seed, index) => {
        try {
            fuzz(seed);
            return [];
        } catch (error) {
            return [`seed ${index}: ${error instanceof Error ? error.message : String(error)}`];
        }
    });
};

describe("fuzz targets over the fixed corpus", () => {

    it.each(FUZZ_TARGETS.map(target => [target.name, target] as const))("%s runs every seed without a finding", async (_name, target) => {
        expect(await findingsOf(target)).toEqual([]);
    });

    it.each(FUZZ_TARGETS.map(target => [target.name, target] as const))("%s has seeds no longer than its input limit", (_name, target) => {
        const seeds = target.seeds();

        expect(seeds.length).toBeGreaterThan(0);
        expect(seeds.filter(seed => seed.length > target.maxLength)).toEqual([]);
    });
});
