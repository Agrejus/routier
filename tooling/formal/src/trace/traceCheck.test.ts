import { describe, expect, it } from "@jest/globals";
import { join } from "node:path";
import { checkTraces } from "./traceCheck";
import { tla } from "./tlaValue";

const step = (action: "Up" | "Down", count: number) => tla.record({ action: tla.str(action), count: tla.int(count) });

const check = (traces: Parameters<typeof checkTraces>[0]["traces"]) =>
    checkTraces({ modelDirectory: join(__dirname, "fixtures", "Steps"), traceModule: "StepsTrace", dataModule: "StepsTraceData", config: "Trace.cfg", traces });

describe("checkTraces", () => {
    it("accepts traces the model allows", async () => {
        const result = await check([tla.seq([step("Up", 1), step("Up", 2), step("Down", 1)]), tla.seq([])]);

        expect(result.verdict.kind).toBe("passed");
    }, 120000);

    it("reports a trace the model cannot follow as a deadlock", async () => {
        const result = await check([tla.seq([step("Up", 1)]), tla.seq([step("Down", -1)])]);

        expect(result.verdict).toMatchObject({ kind: "violated", property: "Error: Deadlock reached." });
    }, 120000);

    it("reports a step whose observed state disagrees with the model", async () => {
        const result = await check([tla.seq([step("Up", 2)])]);

        expect(result.verdict.kind).toBe("violated");
    }, 120000);

    it("refuses to run without a trace", async () => {
        await expect(check([])).rejects.toThrow("no traces to check");
    });
});
