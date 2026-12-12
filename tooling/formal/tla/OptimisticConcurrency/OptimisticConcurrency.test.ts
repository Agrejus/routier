import { describe, expect, it } from "@jest/globals";
import { runTlc } from "../../src/tlc";

const check = (config: string) => runTlc({ directory: __dirname, module: "OptimisticConcurrency.tla", config });

describe("OptimisticConcurrency model", () => {
    it("loses no checked update and never lowers the version while every write is checked", async () => {
        expect((await check("MC_small.cfg")).verdict).toMatchObject({ kind: "passed" });
    }, 120000);

    it.each(["MC_reincarnation.cfg", "MC_unchecked.cfg"])("still finds the lost update of open defect #74 with %s", async config => {
        const { verdict } = await check(config);

        expect(verdict).toMatchObject({ kind: "violated", property: "NoLostCheckedUpdate" });
    }, 120000);
});
