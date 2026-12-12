import { describe, expect, it } from "@jest/globals";
import { runTlc } from "../../src/tlc";

const check = (config: string) => runTlc({ directory: __dirname, module: "ViewWrites.tla", config });

describe("ViewWrites model", () => {
    it("keeps views in order, one write at a time, and ends on the last save", async () => {
        expect((await check("MC_small.cfg")).verdict).toMatchObject({ kind: "passed" });
    }, 120000);

    it("finds the write a disposed view still made before queued writes checked dispose", async () => {
        const { verdict } = await check("MC_beforeFix.cfg");

        expect(verdict).toMatchObject({ kind: "violated", property: "NoWriteAfterDispose" });
    }, 120000);
});
