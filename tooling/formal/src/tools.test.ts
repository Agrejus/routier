import { afterEach, describe, expect, it } from "@jest/globals";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultCacheDir, ensureFormalTools, sha256Of, TLA_TOOLS, verifyChecksum } from "./tools";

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

describe("ensureFormalTools", () => {
    let cacheDir = "";

    afterEach(async () => {
        await rm(cacheDir, { recursive: true, force: true });
    });

    it("refuses a cached jar whose checksum does not match", async () => {
        cacheDir = await mkdtemp(join(tmpdir(), "routier-formal-test-"));
        await writeFile(join(cacheDir, TLA_TOOLS.fileName), "not the jar");
        await expect(ensureFormalTools(cacheDir)).rejects.toThrow(`${TLA_TOOLS.fileName}: expected sha256`);
    });
});
