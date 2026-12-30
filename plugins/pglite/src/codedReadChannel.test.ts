import { describe, expect, it } from "@jest/globals";
import { ChunkEncoder, TRANSFER_VERSION, TransferPlan } from "@routier/core/transfer";
import { CodedReadUnavailable, codedReadChannel, isCodedReadUnavailable } from "./codedReadChannel";
import { CodedReadRequest, CodedReadResponse } from "./codedReads";

const PLAN: TransferPlan = { version: TRANSFER_VERSION, columns: [{ name: "id", encoding: "float64" }] };

type Listener = (event: MessageEvent) => void;

const page = () => {
    const requests: CodedReadRequest[] = [];
    const listeners: Listener[] = [];
    const channel = codedReadChannel({
        postMessage: message => requests.push(message),
        addEventListener: (type, listener) => {
            if (type === "message") {
                listeners.push(listener);
            }
        },
    });
    const answer = (data: CodedReadResponse) => listeners.forEach(listener => listener(new MessageEvent("message", { data })));

    return { channel, requests, answer };
};

const chunkOf = (id: number, seq: number): CodedReadResponse => {
    const encoder = new ChunkEncoder(PLAN);

    encoder.appendRow([seq]);

    return { type: "routier-coded-read", id, ok: true, chunk: encoder.take().payload, seq, last: true };
};

describe("isCodedReadUnavailable", () => {
    it.each([
        ["null", null],
        ["undefined", undefined],
        ["an ordinary Error", new Error("boom")],
        ["an object whose flag is not exactly true", { codedReadUnavailable: "true" }],
    ])("is false for %s", (_, error) => {
        expect(isCodedReadUnavailable(error)).toBe(false);
    });

    it("is true for a CodedReadUnavailable", () => {
        expect(isCodedReadUnavailable(new CodedReadUnavailable("no leader"))).toBe(true);
    });
});

describe("the coded-read channel on the page", () => {
    it("posts each read tagged, with ids counting up from zero", () => {
        const { channel, requests } = page();

        void channel.read("SELECT a", [1], PLAN);
        void channel.read("SELECT b", [], PLAN);

        expect(requests).toEqual([
            { type: "routier-coded-read", id: 0, sql: "SELECT a", params: [1], plan: PLAN },
            { type: "routier-coded-read", id: 1, sql: "SELECT b", params: [], plan: PLAN },
        ]);
    });

    it("rejects an unavailable answer as CodedReadUnavailable carrying the worker's reason", async () => {
        const { channel, answer } = page();
        const read = channel.read("SELECT", [], PLAN);

        answer({ type: "routier-coded-read", id: 0, ok: false, unavailable: true, error: "not the leader" });

        await expect(read).rejects.toThrow(new Error("coded reads are unavailable on this worker: not the leader"));
        await expect(read.catch(isCodedReadUnavailable)).resolves.toBe(true);
    });

    it("rejects an ordinary failure as an error that is not CodedReadUnavailable", async () => {
        const { channel, answer } = page();
        const read = channel.read("SELECT", [], PLAN).catch((error: Error) => error);

        answer({ type: "routier-coded-read", id: 0, ok: false, error: "syntax error" });

        expect(isCodedReadUnavailable(await read)).toBe(false);
    });

    it("names the chunk that arrived and the chunk that was due", async () => {
        const { channel, answer } = page();
        const read = channel.read("SELECT", [], PLAN);

        answer(chunkOf(0, 1));

        await expect(read).rejects.toThrow("The worker's chunk 1 arrived where chunk 0 was due, so the result would have rows missing, repeated or out of order.");
    });
});
