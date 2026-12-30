import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { ChunkEncoder, TRANSFER_VERSION, TransferPlan } from "@routier/core/transfer";
import { ChunkOutcome, Delivery, deliveryArbitrary, expectedOutcome } from "@routier/test-utils/arbitraries/chunks";
import { codedReadChannel } from "./codedReadChannel";
import { CODED_READ, CodedReadRequest, CodedReadResponse } from "./codedReads";

const PLAN: TransferPlan = {
    version: TRANSFER_VERSION,
    columns: [{ name: "id", encoding: "float64" }, { name: "name", encoding: "clone" }],
};

type Worker = Parameters<typeof codedReadChannel>[0];
type Listener = Parameters<Worker["addEventListener"]>[1];
type Settled = Awaited<ReturnType<ReturnType<typeof codedReadChannel>["read"]>>;

const responsesFor = (id: number, delivery: Delivery): CodedReadResponse[] => {
    const encoder = new ChunkEncoder(PLAN);

    return delivery.chunks.map((rows, index) => {
        rows.forEach(row => encoder.appendRow(row));

        return { type: CODED_READ, id, ok: true, chunk: encoder.take().payload, seq: index, last: index === delivery.chunks.length - 1 };
    });
};

const flushed = () => new Promise(resolve => setImmediate(resolve));

const deliver = async (delivery: Delivery): Promise<{ outcome: ChunkOutcome; rows: Settled }> => {
    const requests: CodedReadRequest[] = [];
    const listeners: Listener[] = [];
    const worker: Worker = {
        postMessage: message => requests.push(message),
        addEventListener: (_, listener) => listeners.push(listener),
    };
    const channel = codedReadChannel(worker);
    let outcome: ChunkOutcome = "pending";
    let rows: Settled = [];

    channel.read("SELECT", [], PLAN).then(
        resolved => {
            outcome = "resolved";
            rows = resolved;
        },
        () => {
            outcome = "rejected";
        },
    );

    const responses = responsesFor(requests[0]?.id ?? -1, delivery);

    for (const data of delivery.order.flatMap(index => responses.slice(index, index + 1))) {
        listeners.forEach(listener => listener(new MessageEvent("message", { data })));
    }

    await flushed();

    return { outcome, rows };
};

describe("the coded-read channel over generated chunk deliveries", () => {
    it("resolves with exactly the streamed rows only when every chunk arrives once and in order", async () => {
        await fc.assert(fc.asyncProperty(deliveryArbitrary, async delivery => {
            const outcome = expectedOutcome(delivery);
            const rows = outcome === "resolved" ? delivery.chunks.flat().map(([id, name]) => ({ id, name })) : [];

            expect(await deliver(delivery)).toEqual({ outcome, rows });
        }));
    });

    it.each([
        ["a repeated chunk", [0, 0, 1]],
        ["chunks out of order", [1, 0]],
        ["a missing chunk", [1]],
    ])("rejects %s rather than resolving with the wrong rows", async (_, order) => {
        expect(await deliver({ chunks: [[[1, "a"]], [[2, "b"]]], order })).toEqual({ outcome: "rejected", rows: [] });
    });

    it("stays pending through messages that are not its own", async () => {
        const foreign = fc.oneof(
            fc.constant(null),
            fc.integer(),
            fc.string(),
            fc.record({ type: fc.string().filter(type => type !== CODED_READ), id: fc.constant(0) }),
        );

        await fc.assert(fc.asyncProperty(foreign, async data => {
            const listeners: Listener[] = [];
            const channel = codedReadChannel({ postMessage: () => undefined, addEventListener: (_, listener) => listeners.push(listener) });
            let settled = false;

            channel.read("SELECT", [], PLAN).then(() => { settled = true; }, () => { settled = true; });
            listeners.forEach(listener => listener(new MessageEvent("message", { data })));
            await flushed();

            expect(settled).toBe(false);
        }));
    });
});
