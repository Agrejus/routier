import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import fc from "fast-check";
import { s } from "../builder";

type BroadcastModule = typeof import("./broadcast");
type Subscription = InstanceType<BroadcastModule["SchemaSubscription"]>;
type MessageListener = ((event: { data: object }) => void) | null;

const EPOCH = 1_765_000_000_000;

const schema = s.define("crossTab", { id: s.string().key().identity(), label: s.string().optional() }).compile();

const channelState: { scheduler: fc.Scheduler | null; open: Set<ScheduledChannel> } = { scheduler: null, open: new Set() };

class ScheduledChannel {
    readonly name: string;
    onmessage: MessageListener = null;

    constructor(name: string) {
        this.name = name;
        channelState.open.add(this);
    }

    postMessage(data: object): void {
        const scheduler = channelState.scheduler;
        for (const target of channelState.open) {
            if (target === this || target.name !== this.name || scheduler === null) {
                continue;
            }
            const copy = structuredClone(data);
            void scheduler.schedule(Promise.resolve(), `deliver to ${target.name}`).then(() => {
                if (channelState.open.has(target)) {
                    target.onmessage?.({ data: copy });
                }
            });
        }
    }

    close(): void {
        channelState.open.delete(this);
    }
}

const withPerformance = <T>(timer: object, run: () => T): T => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "performance");
    Object.defineProperty(globalThis, "performance", { configurable: true, writable: true, value: timer });
    try {
        return run();
    } finally {
        if (original !== undefined) {
            Object.defineProperty(globalThis, "performance", original);
        }
    }
};

const tabTimer = (origin: number, clock: { wall: number }) => ({ timeOrigin: EPOCH + origin, now: () => clock.wall - origin });

class Tab {
    readonly received: string[] = [];
    listener: Subscription | null = null;
    subscribedAtStep = 0;
    private readonly module: BroadcastModule;
    private readonly timer: object;
    private readonly sender: Subscription;

    constructor(module: BroadcastModule, timer: object) {
        this.module = module;
        this.timer = timer;
        this.sender = withPerformance(timer, () => new module.SchemaSubscription(schema));
    }

    subscribe(step: number): void {
        this.received.length = 0;
        this.subscribedAtStep = step;
        const listener = withPerformance(this.timer, () => new this.module.SchemaSubscription(schema));
        listener.onMessage(changes => this.received.push(...changes.adds.map(entity => entity.id)));
        this.listener = listener;
    }

    dispose(): void {
        this.listener?.dispose();
        this.listener = null;
    }

    send(id: string): void {
        withPerformance(this.timer, () => this.sender.send({ adds: [{ id }], updates: [], removals: [], unknown: [] }));
    }

    close(): void {
        this.dispose();
        this.sender.dispose();
    }
}

const loadTabModule = async (): Promise<BroadcastModule> => {
    const holder: { module?: BroadcastModule } = {};
    await jest.isolateModulesAsync(async () => {
        holder.module = await import("./broadcast");
    });
    if (holder.module === undefined) {
        throw new Error("the broadcast module did not load");
    }
    return holder.module;
};

const openTabs = async (laterOrigin: number, clock: { wall: number }): Promise<[Tab, Tab]> => [
    new Tab(await loadTabModule(), tabTimer(0, clock)),
    new Tab(await loadTabModule(), tabTimer(laterOrigin, clock)),
];

type TabCommand =
    | { readonly kind: "advance"; readonly ms: number }
    | { readonly kind: "subscribe" | "dispose" | "send"; readonly tab: 0 | 1 }
    | { readonly kind: "deliver" };

const commandArbitrary: fc.Arbitrary<TabCommand> = fc.oneof(
    fc.integer({ min: 0, max: 3000 }).map((ms): TabCommand => ({ kind: "advance", ms })),
    fc.tuple(fc.constantFrom("subscribe" as const, "dispose" as const, "send" as const), fc.constantFrom(0 as const, 1 as const)).map(([kind, tab]): TabCommand => ({ kind, tab })),
    fc.constant<TabCommand>({ kind: "deliver" }),
);

describe("SchemaSubscription across tabs", () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "BroadcastChannel");

    beforeEach(() => {
        Object.defineProperty(globalThis, "BroadcastChannel", { configurable: true, writable: true, value: ScheduledChannel });
        channelState.open.clear();
    });

    afterEach(() => {
        channelState.scheduler = null;
        channelState.open.clear();
        if (original !== undefined) {
            Object.defineProperty(globalThis, "BroadcastChannel", original);
        }
    });

    it("delivers a change from a tab opened later to a listener created before the change", async () => {
        await fc.assert(fc.asyncProperty(fc.scheduler(), async scheduler => {
            channelState.scheduler = scheduler;
            const clock = { wall: 6_000 };
            const [older, newer] = await openTabs(5_000, clock);
            older.subscribe(1);
            clock.wall = 7_000;

            newer.send("late");
            await scheduler.waitAll();
            older.close();
            newer.close();

            expect(older.received).toEqual(["late"]);
        }), { numRuns: 1 });
    });

    it("falls back to the wall clock when the platform has no high-resolution timer", async () => {
        await fc.assert(fc.asyncProperty(fc.scheduler(), async scheduler => {
            channelState.scheduler = scheduler;
            const wall = jest.spyOn(Date, "now");
            const sender = new Tab(await loadTabModule(), {});
            const receiver = new Tab(await loadTabModule(), {});
            wall.mockReturnValue(1_000);
            sender.send("before");
            wall.mockReturnValue(2_000);
            receiver.subscribe(1);
            wall.mockReturnValue(3_000);
            sender.send("after");

            await scheduler.waitAll();
            wall.mockRestore();
            sender.close();
            receiver.close();

            expect(receiver.received).toEqual(["after"]);
        }), { numRuns: 1 });
    });

    it("gives every listener each change sent after it subscribed exactly once, in any delivery order", async () => {
        await fc.assert(fc.asyncProperty(
            fc.scheduler(),
            fc.integer({ min: 0, max: 100_000 }),
            fc.array(commandArbitrary, { maxLength: 30 }),
            async (scheduler, laterOrigin, commands) => {
                channelState.scheduler = scheduler;
                const clock = { wall: laterOrigin + 1 };
                const tabs = await openTabs(laterOrigin, clock);
                const sent: Array<{ id: string; step: number }> = [];

                for (const [step, command] of commands.entries()) {
                    if (command.kind === "advance") {
                        clock.wall += command.ms;
                    } else if (command.kind === "deliver") {
                        await (scheduler.count() > 0 ? scheduler.waitOne() : Promise.resolve());
                    } else if (command.kind === "send") {
                        sent.push({ id: `c${step}`, step });
                        tabs[command.tab].send(`c${step}`);
                    } else if (command.kind === "subscribe" && tabs[command.tab].listener === null) {
                        tabs[command.tab].subscribe(step);
                    } else if (command.kind === "dispose") {
                        tabs[command.tab].dispose();
                    }
                }
                await scheduler.waitAll();
                const owed = tabs.map(tab => (tab.listener === null ? [] : sent.filter(change => change.step > tab.subscribedAtStep).map(change => change.id)));
                const received = tabs.map(tab => [...tab.received]);
                tabs.forEach(tab => tab.close());

                received.forEach((ids, index) => {
                    expect(new Set(ids).size).toBe(ids.length);
                    expect(ids).toEqual(expect.arrayContaining(owed[index] ?? []));
                });
            },
        ));
    });
});
