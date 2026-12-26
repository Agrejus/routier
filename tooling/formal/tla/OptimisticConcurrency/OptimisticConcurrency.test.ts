import { describe, expect, it } from "@jest/globals";
import { runTlc } from "../../src/tlc";

const check = (config: string) => runTlc({ directory: __dirname, module: "OptimisticConcurrency.tla", config });

describe("OptimisticConcurrency model", () => {
    it("loses no checked update and never lowers the version while every write is checked", async () => {
        expect((await check("MC_small.cfg")).verdict).toMatchObject({ kind: "passed" });
    }, 300000);

    it.each(["MC_reincarnation.cfg", "MC_unchecked.cfg"])("loses no checked update with fresh tokens under %s (defect #81)", async config => {
        expect((await check(config)).verdict).toMatchObject({ kind: "passed" });
    }, 300000);

    it("still finds the lost update when a removed and re-added row reuses its token", async () => {
        const { verdict } = await check("MC_reused_tokens.cfg");

        expect(verdict).toMatchObject({ kind: "violated", property: "NoLostCheckedUpdate" });
    }, 300000);
});
