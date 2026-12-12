import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asFindingAwareFuzzFn, initFuzzing, OptionsManager, OptionSource, registerGlobals, startFuzzingNoInit } from "@jazzer.js/core";
import { fuzzingOptions, parseFuzzArgs, workDirectoryFor } from "./fuzzOptions";
import { FUZZ_TARGETS } from "./targets";

const main = async (): Promise<void> => {
    const request = parseFuzzArgs(process.argv.slice(2), FUZZ_TARGETS);

    process.env.ROUTIER_LOG_LEVEL ??= "silent";
    const root = process.env.ROUTIER_FUZZ_DIR ?? join(tmpdir(), "routier-fuzz");
    const directories = workDirectoryFor(root, request.target);

    mkdirSync(directories.corpus, { recursive: true });
    mkdirSync(directories.findings, { recursive: true });
    request.target.seeds().forEach((seed, index) => writeFileSync(join(directories.corpus, `seed-${index}`), Uint8Array.from(seed)));

    const options = new OptionsManager(OptionSource.DefaultCLIOptions).merge(fuzzingOptions(request, root), OptionSource.CommandLineArguments);

    registerGlobals(options);
    await initFuzzing(options);

    const result = await startFuzzingNoInit(asFindingAwareFuzzFn(await request.target.load()), options);

    console.log(`fuzz target '${request.target.name}' finished with exit code ${result.returnCode}; findings go to ${directories.findings}`);
    process.exitCode = result.returnCode;
};

if (require.main === module) {
    main().catch((error: Error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
