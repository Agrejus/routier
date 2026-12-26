import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { s } from "../builder";
import { SchemaSubscription } from "./broadcast";

class RecordingChannel {
    static created: RecordingChannel[] = [];
    readonly name: string;
    readonly unrefTargets: RecordingChannel[] = [];
    onmessage: ((event: { data: object }) => void) | null = null;
    closed = false;

    constructor(name: string) {
        this.name = name;
        RecordingChannel.created.push(this);
    }

    unref(): void {
        this.unrefTargets.push(this);
    }

    postMessage(data: object): void {
        for (const target of RecordingChannel.created) {
            if (target !== this && !target.closed && target.name === this.name) {
                target.onmessage?.({ data: structuredClone(data) });
            }
        }
    }

    close(): void {
        this.closed = true;
    }
}

const schema = s.define("broadcastLifecycle", { id: s.string().key(), label: s.string().optional() }).compile();
const prefix = "__routier-schema-subscription-channel:";
const open = (scope?: string, signal?: AbortSignal) => new SchemaSubscription(schema, signal, scope);
const change = (): Parameters<ReturnType<typeof open>["send"]>[0] => ({ adds: [{ id: "a" }], updates: [], removals: [], unknown: [] });
const listen = (subscription: ReturnType<typeof open>) => {
    const received: string[] = [];
    subscription.onMessage(changes => received.push(...changes.adds.map(entity => entity.id)));
    return received;
};

type Clock = { perf: number; wall: number };
type Timer = (clock: Clock) => object | undefined;

const atClock = <T>(clock: Clock, timer: Timer, run: () => T): T => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "performance");
    const wall = jest.spyOn(Date, "now").mockReturnValue(clock.wall);
    Object.defineProperty(globalThis, "performance", { configurable: true, writable: true, value: timer(clock) });
    try {
        return run();
    } finally {
        wall.mockRestore();
        if (original !== undefined) {
            Object.defineProperty(globalThis, "performance", original);
        }
    }
};

describe("SchemaSubscription channel lifecycle", () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "BroadcastChannel");

    beforeEach(() => {
        RecordingChannel.created = [];
        Object.defineProperty(globalThis, "BroadcastChannel", { configurable: true, writable: true, value: RecordingChannel });
    });

    afterEach(() => {
        if (original !== undefined) {
            Object.defineProperty(globalThis, "BroadcastChannel", original);
        }
    });

    it.each([
        ["an unscoped", undefined, `${prefix}${schema.id}`],
        ["a scoped", "names-db", `${prefix}${schema.id}|names-db`],
    ])("names %s channel after the schema and the scope", (_, scope, expected) => {
        const subscription = open(scope);

        expect(RecordingChannel.created.map(channel => channel.name)).toEqual([expected, expected]);
        subscription.dispose();
    });

    it("unrefs every channel it opens", () => {
        const subscription = open("unref-db");

        expect(RecordingChannel.created.map(channel => channel.unrefTargets)).toEqual([[RecordingChannel.created[0]], [RecordingChannel.created[1]]]);
        subscription.dispose();
    });

    it("keeps the channels open while another subscription still holds them", () => {
        const first = open("held-db");
        const second = open("held-db");

        first.dispose();

        expect(RecordingChannel.created.map(channel => channel.closed)).toEqual([false, false]);
        second.dispose();
    });

    it("closes the channels when the last subscription is disposed", () => {
        const first = open("last-db");
        const second = open("last-db");

        first.dispose();
        second.dispose();

        expect(RecordingChannel.created.map(channel => channel.closed)).toEqual([true, true]);
    });

    it("keeps the channels open when one subscription is disposed twice", () => {
        const twice = open("twice-db");
        const remaining = open("twice-db");

        twice.dispose();
        twice.dispose();

        expect(RecordingChannel.created.map(channel => channel.closed)).toEqual([false, false]);
        remaining.dispose();
    });

    it("keeps delivering to the other listeners after one listener is disposed", () => {
        const leaving = open("remove-db");
        const staying = open("remove-db");
        listen(leaving);
        const received = listen(staying);
        const sender = open("remove-db");
        const peer = new RecordingChannel(RecordingChannel.created[0]?.name ?? "");

        leaving.dispose();
        peer.postMessage({ data: change(), timestamp: Number.MAX_SAFE_INTEGER });

        expect(received).toEqual(["a"]);
        [staying, sender].forEach(subscription => subscription.dispose());
    });

    it("stops delivering once its abort signal fires", () => {
        const controller = new AbortController();
        const received = listen(open("abort-db", controller.signal));
        const peer = new RecordingChannel(RecordingChannel.created[0]?.name ?? "");

        controller.abort();
        peer.postMessage({ data: change(), timestamp: Number.MAX_SAFE_INTEGER });

        expect(received).toEqual([]);
    });

    it("listens for its abort signal only once", () => {
        const signal = new AbortController().signal;
        const addEventListener = jest.spyOn(signal, "addEventListener");

        open("once-db", signal).dispose();

        expect(addEventListener).toHaveBeenCalledWith("abort", expect.any(Function), { once: true });
    });

    const fullTimer: Timer = clock => ({ timeOrigin: 0, now: () => clock.perf });
    const noTimer: Timer = () => undefined;
    const timerWithoutNow: Timer = () => ({ timeOrigin: 0 });
    const timerWithoutOrigin: Timer = clock => ({ now: () => clock.perf });

    it.each([
        ["a full high-resolution timer", fullTimer, { perf: 1000, wall: 5000 }, { perf: 2000, wall: 3000 }, ["a"]],
        ["no timer", noTimer, { perf: 0, wall: 1000 }, { perf: 0, wall: 2000 }, ["a"]],
        ["a timer without now", timerWithoutNow, { perf: 0, wall: 1000 }, { perf: 0, wall: 2000 }, ["a"]],
        ["a timer without timeOrigin", timerWithoutOrigin, { perf: 1, wall: 2000 }, { perf: 1, wall: 1000 }, []],
    ])("orders a change against its listener using %s", (_, timer, created, sent, expected) => {
        const scope = `clock-db-${timer.name}`;
        const listener = atClock(created, timer, () => open(scope));
        const received = listen(listener);
        const sender = atClock(created, timer, () => open(scope));

        atClock(sent, timer, () => sender.send(change()));

        expect(received).toEqual(expected);
        [listener, sender].forEach(subscription => subscription.dispose());
    });
});
