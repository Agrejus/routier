import { describe, expect, it } from "@jest/globals";
import { runTlc } from "../../src/tlc";

const check = (config: string) => runTlc({ directory: __dirname, module: "WriteBatching.tla", config });

describe("WriteBatching model", () => {
    it("applies and answers every write once when isAtomic is only promised for atomic plugins", async () => {
        expect((await check("MC_small.cfg")).verdict).toMatchObject({ kind: "passed" });
    }, 120000);

    it("applies a write twice when isAtomic is promised for a plugin that is not atomic", async () => {
        const { verdict } = await check("MC_misuse.cfg");

        expect(verdict).toMatchObject({ kind: "violated", property: "AppliedAtMostOnce" });
    }, 120000);
});
