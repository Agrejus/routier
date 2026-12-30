import { afterEach, describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { CHUNK_ROWS, TRANSFER_VERSION, TransferPlan } from "@routier/core/transfer";
import { codedReadChannel, isCodedReadUnavailable } from "./codedReadChannel";
import { CodedReadSource, serveCodedReads } from "./codedReads";

const PLAN: TransferPlan = {
    version: TRANSFER_VERSION,
    columns: [{ name: "id", encoding: "float64" }, { name: "name", encoding: "clone" }],
};

type Worker = Parameters<typeof codedReadChannel>[0];
type Listener = Parameters<Worker["addEventListener"]>[1];
type Row = [number, string];

const dispatch = (listeners: readonly Listener[], data: object) =>
    queueMicrotask(() => listeners.forEach(listener => listener(new MessageEvent("message", { data }))));

const connected = (source: () => CodedReadSource | null) => {
    const workerListeners: Listener[] = [];
    const pageListeners: Listener[] = [];

    Object.defineProperty(globalThis, "self", {
        configurable: true,
        value: {
            addEventListener: (_: string, listener: Listener) => workerListeners.push(listener),
            postMessage: (message: object) => dispatch(pageListeners, message),
        },
    });

    serveCodedReads(source);

    return codedReadChannel({
        postMessage: message => dispatch(workerListeners, message),
        addEventListener: (_, listener) => pageListeners.push(listener),
    });
};

const returning = (rows: readonly (readonly (number | string)[])[]) => () => ({ query: async () => ({ rows: rows.map(row => [...row]) }) });

const rowCount = fc.oneof(
    { arbitrary: fc.constantFrom(CHUNK_ROWS - 1, CHUNK_ROWS, CHUNK_ROWS + 1, 2 * CHUNK_ROWS + 1), weight: 1 },
    { arbitrary: fc.nat({ max: 40 }), weight: 4 },
);

afterEach(() => {
    Reflect.deleteProperty(globalThis, "self");
});

describe("a coded read from the worker to the page", () => {
    it("returns every row the database returned, in order, across chunk boundaries", async () => {
        await fc.assert(fc.asyncProperty(rowCount, fc.string({ maxLength: 3 }), async (count, name) => {
            const rows = Array.from({ length: count }, (_, index): Row => [index, `${name}${index}`]);

            await expect(connected(returning(rows)).read("SELECT", [], PLAN)).resolves.toEqual(rows.map(([id, label]) => ({ id, name: label })));
        }));
    });

    it("rejects as unavailable on a worker that holds no database", async () => {
        const failure = await connected(() => null).read("SELECT", [], PLAN).catch((error: Error) => error);

        expect(isCodedReadUnavailable(failure)).toBe(true);
    });

    it("rejects with the database's own message when the query fails", async () => {
        const failing = () => ({ query: async () => Promise.reject(new Error("relation does not exist")) });

        await expect(connected(failing).read("SELECT", [], PLAN)).rejects.toThrow("relation does not exist");
    });

    it("rejects a chunk that does not decode", async () => {
        const jsonPlan: TransferPlan = { version: TRANSFER_VERSION, columns: [{ name: "meta", encoding: "json" }] };

        await expect(connected(returning([["{not json"]])).read("SELECT", [], jsonPlan)).rejects.toThrow(/column 'meta'/);
    });
});
