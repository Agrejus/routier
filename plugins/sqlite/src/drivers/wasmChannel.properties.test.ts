import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { ChunkEncoder, TRANSFER_VERSION, TransferPlan } from "@routier/core/transfer";
import { ChunkOutcome, Delivery, deliveryArbitrary, expectedOutcome } from "@routier/test-utils/arbitraries/chunks";
import { WorkerChannel, WorkerLike } from "./wasmChannel";
import type { WorkerResponse } from "./wasmWorker";

const PLAN: TransferPlan = {
    version: TRANSFER_VERSION,
    columns: [{ name: "id", encoding: "float64" }, { name: "name", encoding: "clone" }],
};

type Settled = Awaited<ReturnType<WorkerChannel["send"]>>;

const responsesFor = (id: number, delivery: Delivery): WorkerResponse[] => {
    const encoder = new ChunkEncoder(PLAN);

    return delivery.chunks.map((rows, index) => {
        rows.forEach(row => encoder.appendRow(row));

        return { id, ok: true, chunk: encoder.take().payload, seq: index, last: index === delivery.chunks.length - 1 };
    });
};

const flushed = () => new Promise(resolve => setImmediate(resolve));

const deliver = async (delivery: Delivery): Promise<{ outcome: ChunkOutcome; rows: Settled }> => {
    const requests: number[] = [];
    const worker: WorkerLike = {
        onmessage: null,
        onerror: null,
        postMessage(message: { id: number }) {
            requests.push(message.id);
        },
    };
    const channel = new WorkerChannel(worker);
    let outcome: ChunkOutcome = "pending";
    let rows: Settled = [];

    channel.send({ kind: "all", databaseName: "db", sql: "SELECT", params: [], plan: PLAN }).then(
        resolved => {
            outcome = "resolved";
            rows = resolved;
        },
        () => {
            outcome = "rejected";
        },
    );

    const responses = responsesFor(requests[0] ?? -1, delivery);

    for (const data of delivery.order.flatMap(index => responses.slice(index, index + 1))) {
        worker.onmessage?.({ data });
    }

    await flushed();

    return { outcome, rows };
};

describe("WorkerChannel over generated chunk deliveries", () => {
    it("resolves with exactly the streamed rows only when every chunk arrives once and in order", async () => {
        await fc.assert(fc.asyncProperty(deliveryArbitrary, async delivery => {
            const outcome = expectedOutcome(delivery);
            const rows = outcome === "resolved" ? delivery.chunks.flat().map(([id, name]) => ({ id, name })) : [];

            expect(await deliver(delivery)).toEqual({ outcome, rows });
        }));
    });
});
