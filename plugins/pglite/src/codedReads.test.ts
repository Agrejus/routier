import { afterEach, describe, expect, it } from "@jest/globals";
import { TRANSFER_VERSION, TransferPlan } from "@routier/core/transfer";
import { CodedReadResponse, CodedReadSource, serveCodedReads } from "./codedReads";

const PLAN: TransferPlan = { version: TRANSFER_VERSION, columns: [{ name: "id", encoding: "float64" }] };

type QueryCall = Parameters<CodedReadSource["query"]>;
type Posted = { message: CodedReadResponse; transfer: readonly ArrayBufferLike[] };
type WorkerListener = (event: MessageEvent) => Promise<void>;

const REQUEST = { type: "routier-coded-read", id: 7, sql: "SELECT id", params: [1], plan: PLAN };

const serving = (source: () => CodedReadSource | null) => {
    const listeners: WorkerListener[] = [];
    const posted: Posted[] = [];

    Object.defineProperty(globalThis, "self", {
        configurable: true,
        value: {
            addEventListener: (type: string, listener: WorkerListener) => {
                if (type === "message") {
                    listeners.push(listener);
                }
            },
            postMessage: (message: CodedReadResponse, transfer: readonly ArrayBufferLike[]) => posted.push({ message, transfer }),
        },
    });

    serveCodedReads(source);

    return async (data: object | null): Promise<Posted[]> => {
        await Promise.all(listeners.map(listener => listener(new MessageEvent("message", { data }))));

        return posted;
    };
};

const holding = (rows: number[][], calls: QueryCall[] = []) => () => ({
    query: async (...call: QueryCall) => {
        calls.push(call);

        return { rows };
    },
});

const throwing = (thrown: Error | string | null | undefined) => () => ({
    query: async () => {
        throw thrown;
    },
});

afterEach(() => {
    Reflect.deleteProperty(globalThis, "self");
});

describe("serving coded reads on the worker", () => {
    it.each([
        ["no data", null],
        ["an untagged message", { kind: "init" }],
        ["another protocol's message", { type: "pglite-ready", id: 7 }],
    ])("ignores %s", async (_, data) => {
        const calls: QueryCall[] = [];

        expect({ posted: await serving(holding([[1]], calls))(data), calls }).toEqual({ posted: [], calls: [] });
    });

    it("answers as unavailable, with nothing to transfer, when the worker holds no database", async () => {
        expect(await serving(() => null)(REQUEST)).toEqual([{
            message: { type: "routier-coded-read", id: 7, ok: false, unavailable: true, error: "this worker does not hold the database" },
            transfer: [],
        }]);
    });

    it.each([
        ["an Error", new Error("relation does not exist"), "relation does not exist"],
        ["a string", "plain text", "plain text"],
        ["undefined", undefined, "undefined"],
        ["null", null, "null"],
    ])("reports a query that throws %s by its text, with nothing to transfer", async (_, thrown, error) => {
        expect(await serving(throwing(thrown))(REQUEST)).toEqual([{
            message: { type: "routier-coded-read", id: 7, ok: false, error },
            transfer: [],
        }]);
    });

    it("asks the database for positional rows with the request's statement and parameters", async () => {
        const calls: QueryCall[] = [];

        await serving(holding([[1]], calls))(REQUEST);

        expect(calls).toEqual([["SELECT id", [1], { rowMode: "array" }]]);
    });

    it("posts rows that fit one chunk as a single last chunk", async () => {
        const posted = await serving(holding([[1], [2], [3]]))(REQUEST);

        expect(posted.map(({ message }) => message)).toMatchObject([{ type: "routier-coded-read", id: 7, ok: true, seq: 0, last: true }]);
    });
});
