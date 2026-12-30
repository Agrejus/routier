import { describe, expect, it } from "@jest/globals";
import { runTlc } from "../../src/tlc";

const job = (config: string) => ({ directory: __dirname, module: "SyncEngine.tla", config });

describe("SyncEngine model", () => {
    it("holds every ack property in the small model", async () => {
        const result = await runTlc(job("MC_small.cfg"));

        expect(result.verdict.kind).toBe("passed");
    }, 120000);

    it("lets a mirror end on an older value when two saves overlap without ordering", async () => {
        const result = await runTlc(job("MC_unordered.cfg"));

        expect(result.verdict).toMatchObject({ kind: "violated", property: "MirrorsConverge" });
    }, 120000);

    it("keeps mirrors in step with the source when each mirror applies saves in order", async () => {
        const result = await runTlc(job("MC_ordered.cfg"));

        expect(result.verdict.kind).toBe("passed");
    }, 120000);
});
