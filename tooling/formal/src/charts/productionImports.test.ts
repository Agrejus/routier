import { describe, expect, it } from "@jest/globals";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const repoRoot = join(__dirname, "..", "..", "..", "..");

const XSTATE_IMPORT = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']xstate(?:\/[^"']*)?["']/;
const TEST_FILE = /\.(?:test|spec)\.tsx?$/;
const TEST_DIRECTORY = /(?:^|[\\/])(?:tests|__tests__|node_modules|dist)(?:[\\/]|$)/;

const sourceFiles = (directory: string): string[] =>
    readdirSync(directory, { recursive: true, encoding: "utf8" })
        .filter(file => /\.tsx?$/.test(file) && !TEST_FILE.test(file) && !TEST_DIRECTORY.test(file))
        .map(file => join(directory, file));

const xstateImporters = (directories: readonly string[]): string[] =>
    directories
        .flatMap(sourceFiles)
        .filter(file => XSTATE_IMPORT.test(readFileSync(file, "utf8")))
        .map(file => relative(repoRoot, file).split(sep).join("/"));

const productionSources = (): string[] => [
    join(repoRoot, "core", "src"),
    join(repoRoot, "datastore", "src"),
    join(repoRoot, "cli", "src"),
    ...readdirSync(join(repoRoot, "plugins")).map(plugin => join(repoRoot, "plugins", plugin, "src")),
].filter(directory => existsSync(directory));

describe("xstate in production code", () => {
    it("is imported by no production source file", () => {
        expect(xstateImporters(productionSources())).toEqual([]);
    });

    it("is found where the chart helpers import it", () => {
        expect(xstateImporters([join(repoRoot, "tooling", "formal", "src", "charts")])).toEqual(
            expect.arrayContaining(["tooling/formal/src/charts/chart.ts", "tooling/formal/src/charts/paths.ts"]),
        );
    });
});
