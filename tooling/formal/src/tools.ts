import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export type PinnedDownload = {
    readonly fileName: string;
    readonly url: string;
    readonly sha256: string;
};

export const TLA_TOOLS: PinnedDownload = {
    fileName: "tla2tools-1.7.4.jar",
    url: "https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar",
    sha256: "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88",
};

export const TEMURIN_JRE: PinnedDownload = {
    fileName: "temurin-jre-21.0.13.1_2-linux-x64.tar.gz",
    url: "https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jre_x64_linux_hotspot_21.0.13.1_2.tar.gz",
    sha256: "18f44fab9065217f3ba61d0eef8a7b5f3c3713aa7293001b0d4ac10ede3850f0",
};

export type FormalTools = {
    readonly java: string;
    readonly tlaToolsJar: string;
};

export const sha256Of = (bytes: Uint8Array): string =>
    createHash("sha256").update(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)).digest("hex");

export const defaultCacheDir = (): string => process.env["ROUTIER_FORMAL_CACHE"] ?? join(homedir(), ".cache", "routier-formal");

export const verifyChecksum = (download: PinnedDownload, bytes: Uint8Array): void => {
    const actual = sha256Of(bytes);
    if (actual !== download.sha256) {
        throw new Error(`${download.fileName}: expected sha256 ${download.sha256}, got ${actual}`);
    }
};

const fetchPinned = async (download: PinnedDownload, cacheDir: string): Promise<string> => {
    const target = join(cacheDir, download.fileName);
    if (existsSync(target)) {
        verifyChecksum(download, new Uint8Array(await readFile(target)));
        return target;
    }
    const response = await fetch(download.url);
    if (!response.ok) {
        throw new Error(`${download.fileName}: download failed with HTTP ${response.status}`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    verifyChecksum(download, bytes);
    await writeFile(`${target}.partial`, bytes);
    await rename(`${target}.partial`, target);
    return target;
};

const systemJava = (): string | null => process.env["ROUTIER_FORMAL_JAVA"] ?? null;

const ensureJre = async (cacheDir: string): Promise<string> => {
    const jreDir = join(cacheDir, "temurin-jre-21.0.13.1_2");
    const java = join(jreDir, "bin", "java");
    if (existsSync(java)) {
        return java;
    }
    const archive = await fetchPinned(TEMURIN_JRE, cacheDir);
    await mkdir(jreDir, { recursive: true });
    await run("tar", ["-xzf", archive, "-C", jreDir, "--strip-components=1"]);
    return java;
};

export const ensureFormalTools = async (cacheDir: string = defaultCacheDir()): Promise<FormalTools> => {
    await mkdir(cacheDir, { recursive: true });
    const tlaToolsJar = await fetchPinned(TLA_TOOLS, cacheDir);
    const java = systemJava() ?? (await ensureJre(cacheDir));
    return { java, tlaToolsJar };
};
