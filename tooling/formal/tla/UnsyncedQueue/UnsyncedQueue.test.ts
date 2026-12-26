import { describe, expect, it } from "@jest/globals";
import { runTlc } from "../../src/tlc";

const job = (config: string) => ({ directory: __dirname, module: "UnsyncedQueue.tla", config });

describe("UnsyncedQueue model", () => {
    it("holds every property in the small model", async () => {
        const result = await runTlc(job("MC_small.cfg"));

        expect(result.verdict.kind).toBe("passed");
    }, 120000);

    it("keeps a newer edit when a timed-out request is delivered late", async () => {
        const result = await runTlc(job("MC_stale.cfg"));

        expect(result.verdict.kind).toBe("passed");
    }, 120000);

    it("loses a newer edit to a late request when changes do not supersede older opIds", async () => {
        const result = await runTlc(job("MC_stale_unfixed.cfg"));

        expect(result.verdict).toMatchObject({ kind: "violated", property: "LocalKeepsIntent" });
    }, 120000);

    it("keeps the change that retired a dead-lettered one when the dead request lands late", async () => {
        const result = await runTlc(job("MC_stale_dead.cfg"));

        expect(result.verdict.kind).toBe("passed");
    }, 120000);

    it("loses the change that retired a dead-lettered one when dead rows are not superseded", async () => {
        const result = await runTlc(job("MC_stale_dead_unfixed.cfg"));

        expect(result.verdict).toMatchObject({ kind: "violated", property: "LocalKeepsIntent" });
    }, 120000);
});
