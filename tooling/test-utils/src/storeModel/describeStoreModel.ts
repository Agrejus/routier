import { describe, it } from "@jest/globals";
import type { IDbPlugin } from "@routier/core";
import fc from "fast-check";
import { seedRowsArbitrary } from "../arbitraries/changeOps";
import { storeCommandArbitraries } from "./commands";
import { StoreModel } from "./model";
import { StoreSystem } from "./system";

type StoreModelOptions = {
    readonly reopen?: (plugin: IDbPlugin) => IDbPlugin;
    readonly numRuns?: number;
};

const MAX_COMMANDS = 30;

const TIMEOUT_PER_RUN_MS = 10_000;

const keepPlugin = (plugin: IDbPlugin): IDbPlugin => plugin;

export function describeStoreModel(name: string, factory: () => IDbPlugin, options: StoreModelOptions = {}): void {
    const numRuns = options.numRuns ?? fc.readConfigureGlobal().numRuns ?? 100;

    describe(`store model: ${name}`, () => {
        it("matches a Map model over random adds, updates, removes, queries, saves and reopens", async () => {
            await fc.assert(
                fc.asyncProperty(seedRowsArbitrary, fc.commands(storeCommandArbitraries, { maxCommands: MAX_COMMANDS, size: "max" }), async (seed, commands) => {
                    const system = new StoreSystem(factory(), options.reopen ?? keepPlugin);

                    try {
                        await system.seed(seed);
                        await fc.asyncModelRun(() => ({ model: new StoreModel(seed), real: system }), commands);
                    } finally {
                        await system.close();
                    }
                }),
                { numRuns },
            );
        }, numRuns * TIMEOUT_PER_RUN_MS);
    });
}
