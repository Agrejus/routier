import { describe, expect, it } from "@jest/globals";
import { runTlc } from "../../src/tlc";

const check = (config: string) => runTlc({ directory: __dirname, module: "CacheInvalidation.tla", config });

describe("CacheInvalidation model", () => {
    it("keeps no stale entry once reads check the generation", async () => {
        expect((await check("MC_small.cfg")).verdict).toMatchObject({ kind: "passed" });
    }, 300000);

    it("finds the stale entry the design before the fix allowed", async () => {
        const { verdict } = await check("MC_beforeFix.cfg");

        expect(verdict).toMatchObject({ kind: "violated", property: "NoStaleEntry" });
    }, 300000);
});
