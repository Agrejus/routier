import { afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultCacheDir, ensureFormalTools, sha256Of, TEMURIN_JRE, TLA_TOOLS, verifyChecksum, type PinnedDownload } from "./tools";

const previousCache = process.env["ROUTIER_FORMAL_CACHE"];
const previousJava = process.env["ROUTIER_FORMAL_JAVA"];

afterEach(() => {
    process.env["ROUTIER_FORMAL_CACHE"] = previousCache;
    process.env["ROUTIER_FORMAL_JAVA"] = previousJava;
    if (previousCache === undefined) {
        delete process.env["ROUTIER_FORMAL_CACHE"];
    }
    if (previousJava === undefined) {
        delete process.env["ROUTIER_FORMAL_JAVA"];
    }
});

describe("sha256Of", () => {
    it("hashes bytes to lowercase hex", () => {
        expect(sha256Of(new TextEncoder().encode("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    });
});

describe("verifyChecksum", () => {
    const download = { fileName: "x.bin", url: "https://example.invalid/x", sha256: sha256Of(new TextEncoder().encode("ok")) };

    it("accepts matching bytes", () => {
        expect(() => verifyChecksum(download, new TextEncoder().encode("ok"))).not.toThrow();
    });

    it("rejects bytes that do not match", () => {
        expect(() => verifyChecksum(download, new TextEncoder().encode("tampered"))).toThrow(`x.bin: expected sha256 ${download.sha256}`);
    });
});

describe("defaultCacheDir", () => {
    it("uses the environment override", () => {
        process.env["ROUTIER_FORMAL_CACHE"] = "/somewhere";
        expect(defaultCacheDir()).toBe("/somewhere");
    });

    it("falls back to the user cache", () => {
        delete process.env["ROUTIER_FORMAL_CACHE"];
        expect(defaultCacheDir()).toMatch(/\.cache\/routier-formal$/);
    });
});

describe("pinned downloads", () => {
    it.each([[TLA_TOOLS.fileName, TLA_TOOLS], [TEMURIN_JRE.fileName, TEMURIN_JRE]])("fetches %s from a GitHub release", (_name, download) => {
        expect(download.url).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/.+/);
    });
});

describe("ensureFormalTools", () => {
    const jreDirName = "temurin-jre-21.0.13.1_2";
    const served = new Map<string, Uint8Array<ArrayBuffer>>();
    let cacheDir = "";

    const pinnedBytes = async (download: PinnedDownload): Promise<Uint8Array<ArrayBuffer>> => {
        const cached = join(defaultCacheDir(), download.fileName);
        if (existsSync(cached)) {
            return new Uint8Array(await readFile(cached));
        }
        return new Uint8Array(await (await fetch(download.url)).arrayBuffer());
    };

    const serve = (respond: (url: string) => Response) =>
        jest.spyOn(globalThis, "fetch").mockImplementation(input => Promise.resolve(respond(String(input))));

    const servePinned = () => serve(url => new Response(served.get(url) ?? null, { status: served.has(url) ? 200 : 404 }));

    beforeAll(async () => {
        served.set(TLA_TOOLS.url, await pinnedBytes(TLA_TOOLS));
        served.set(TEMURIN_JRE.url, await pinnedBytes(TEMURIN_JRE));
    }, 300000);

    afterEach(async () => {
        jest.restoreAllMocks();
        await rm(cacheDir, { recursive: true, force: true });
    });

    const freshCache = async (): Promise<string> => {
        cacheDir = await mkdtemp(join(tmpdir(), "routier-formal-test-"));
        return cacheDir;
    };

    it("refuses a cached jar whose checksum does not match", async () => {
        const cache = await freshCache();
        await writeFile(join(cache, TLA_TOOLS.fileName), "not the jar");
        await expect(ensureFormalTools(cache)).rejects.toThrow(`${TLA_TOOLS.fileName}: expected sha256`);
    });

    it("downloads the pinned jar into an empty cache and uses the system java", async () => {
        const cache = await freshCache();
        process.env["ROUTIER_FORMAL_JAVA"] = "/opt/java/bin/java";
        servePinned();

        expect(await ensureFormalTools(cache)).toEqual({ java: "/opt/java/bin/java", tlaToolsJar: join(cache, "tla2tools-1.7.4.jar") });
        expect(await readdir(cache)).toEqual(["tla2tools-1.7.4.jar"]);
    });

    it("refuses a download that fails and caches nothing", async () => {
        const cache = await freshCache();
        serve(() => new Response(null, { status: 503 }));

        await expect(ensureFormalTools(cache)).rejects.toThrow("tla2tools-1.7.4.jar: download failed with HTTP 503");
        expect(await readdir(cache)).toEqual([]);
    });

    it("refuses downloaded bytes that do not match the pin and caches nothing", async () => {
        const cache = await freshCache();
        serve(() => new Response("tampered"));

        await expect(ensureFormalTools(cache)).rejects.toThrow("tla2tools-1.7.4.jar: expected sha256");
        expect(await readdir(cache)).toEqual([]);
    });

    it("unpacks the pinned JRE when no system java is set", async () => {
        const cache = await freshCache();
        delete process.env["ROUTIER_FORMAL_JAVA"];
        servePinned();

        const tools = await ensureFormalTools(cache);

        expect(tools.java).toBe(join(cache, jreDirName, "bin", "java"));
        expect(existsSync(tools.java)).toBe(true);
    }, 120000);

    it("finishes unpacking into a JRE directory an earlier run left without java", async () => {
        const cache = await freshCache();
        delete process.env["ROUTIER_FORMAL_JAVA"];
        await mkdir(join(cache, jreDirName));
        servePinned();

        const tools = await ensureFormalTools(cache);

        expect(existsSync(tools.java)).toBe(true);
    }, 120000);

    it("reuses an unpacked JRE and a cached jar without downloading", async () => {
        const cache = await freshCache();
        delete process.env["ROUTIER_FORMAL_JAVA"];
        await mkdir(join(cache, jreDirName, "bin"), { recursive: true });
        await writeFile(join(cache, jreDirName, "bin", "java"), "");
        await writeFile(join(cache, TLA_TOOLS.fileName), served.get(TLA_TOOLS.url) ?? "");
        const fetched = servePinned();

        expect(await ensureFormalTools(cache)).toEqual({ java: join(cache, jreDirName, "bin", "java"), tlaToolsJar: join(cache, TLA_TOOLS.fileName) });
        expect(fetched).not.toHaveBeenCalled();
    });
});
