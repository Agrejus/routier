import { describe, expect, it } from "@jest/globals";
import { runTlc } from "../../src/tlc";

describe("SwrSync model", () => {
    it("holds every property in the small model", async () => {
        const result = await runTlc({ directory: __dirname, module: "SwrSync.tla", config: "MC_small.cfg" });

        expect(result.verdict.kind).toBe("passed");
    }, 120000);
});
