import { describe, expect, it } from "@jest/globals";
import { WorkerChannel, WorkerLike } from "./wasmChannel";
import type { WorkerRequest } from "./wasmWorker";

const LOAD_ADVICE = "Check that your bundler emitted it, that the .wasm asset is served, and that "
    + "@sqlite.org/sqlite-wasm is installed (npm install @sqlite.org/sqlite-wasm).";

const connected = () => {
    const requests: WorkerRequest[] = [];
    const worker: WorkerLike = {
        onmessage: null,
        onerror: null,
        postMessage(message: WorkerRequest) {
            requests.push(message);
        },
    };

    return { channel: new WorkerChannel(worker), worker, requests };
};

describe("WorkerChannel", () => {
    it("posts each request with ids counting up from zero", () => {
        const { channel, requests } = connected();

        void channel.send({ kind: "all", databaseName: "db", sql: "SELECT a", params: [] });
        void channel.send({ kind: "all", databaseName: "db", sql: "SELECT b", params: [] });

        expect(requests).toEqual([
            { kind: "all", databaseName: "db", sql: "SELECT a", params: [], id: 0 },
            { kind: "all", databaseName: "db", sql: "SELECT b", params: [], id: 1 },
        ]);
    });

    it("resolves an uncoded reply that carries no rows with an empty list", async () => {
        const { channel, worker } = connected();
        const sent = channel.send({ kind: "all", databaseName: "db", sql: "DELETE", params: [] });

        worker.onmessage?.({ data: { id: 0, ok: true } });

        await expect(sent).resolves.toEqual([]);
    });

    it.each([
        ["the worker's message", { message: "boom" }, "boom"],
        ["a placeholder", {}, "no message"],
    ])("fails an in-flight request on a load error naming %s", async (_, event, cause) => {
        const { channel, worker } = connected();
        const sent = channel.send({ kind: "all", databaseName: "db", sql: "SELECT", params: [] });

        worker.onerror?.(event);

        await expect(sent).rejects.toThrow(new Error(`The SQLite worker failed to load (${cause}). ${LOAD_ADVICE}`));
    });
});
