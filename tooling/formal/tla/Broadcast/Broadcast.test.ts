import { describe, expect, it } from "@jest/globals";
import { runTlc } from "../../src/tlc";

const job = (config: string) => ({ directory: __dirname, module: "Broadcast.tla", config });

describe("Broadcast model", () => {
    it("holds every property in the small model", async () => {
        const result = await runTlc(job("MC_small.cfg"));

        expect(result.verdict.kind).toBe("passed");
    }, 120000);

    it("misses a change when each tab stamps messages with its own clock origin", async () => {
        const result = await runTlc(job("MC_tabclock.cfg"));

        expect(result.verdict).toMatchObject({ kind: "violated", property: "NoneMissed" });
    }, 120000);
});
