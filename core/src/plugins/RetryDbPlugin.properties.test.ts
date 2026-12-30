import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import fc from "fast-check";
import { BulkPersistChanges, BulkPersistResult, SchemaCollection } from "../collections";
import {
    PluginEventCallbackPartialResult,
    PluginEventCallbackResult,
    PluginEventPartialResultType,
    PluginEventResult,
    PluginEventResultType,
} from "../results";
import { InferRoot, InferType, s } from "../schema";
import { Query, QueryOptionsCollection } from "./query";
import { RetryDbPlugin } from "./RetryDbPlugin";
import { ITranslatedValue } from "./translators";
import { DbPluginBulkPersistEvent, DbPluginEvent, DbPluginQueryEvent, IDbPlugin } from "./types";

type Timing = "sync" | "microtask";

type Script = { failures: number; timing: Timing };

type WriteOutcome = "success" | "partial" | "error";

const schema = s.define("retry_properties", { id: s.string().key() }).compile();

type Row = InferType<typeof schema>;

const respond = (timing: Timing, run: () => void): void => {
    if (timing === "sync") {
        run();
        return;
    }

    queueMicrotask(run);
};

const writeResult = (id: string, outcome: WriteOutcome): PluginEventPartialResultType<BulkPersistResult> => {
    if (outcome === "success") {
        return PluginEventResult.success(id, new BulkPersistResult());
    }

    if (outcome === "partial") {
        return PluginEventResult.partial(id, new BulkPersistResult(), new Error("partly applied"));
    }

    return PluginEventResult.error(id, new Error("write failed"));
};

class ScriptedPlugin implements IDbPlugin {

    readonly databaseName = "retry-properties";

    readonly queryEvents: DbPluginEvent[] = [];
    readonly queryErrors: Error[] = [];
    persists = 0;
    destroys = 0;

    constructor(private readonly script: Script, private readonly writeOutcome: WriteOutcome = "error") { }

    query<TRoot extends {}, TShape = TRoot>(
        event: DbPluginQueryEvent<TRoot, TShape>,
        done: PluginEventCallbackResult<ITranslatedValue<TShape>>
    ): void {
        this.queryEvents.push(event);

        if (this.queryEvents.length > this.script.failures) {
            respond(this.script.timing, () => done(PluginEventResult.success(event.id)));
            return;
        }

        const error = new Error(`attempt ${this.queryEvents.length} failed`);
        this.queryErrors.push(error);
        respond(this.script.timing, () => done(PluginEventResult.error(event.id, error)));
    }

    bulkPersist(event: DbPluginBulkPersistEvent, done: PluginEventCallbackPartialResult<BulkPersistResult>): void {
        this.persists += 1;
        const result = writeResult(event.id, this.writeOutcome);
        respond(this.script.timing, () => done(result));
    }

    destroy(event: DbPluginEvent, done: PluginEventCallbackResult<never>): void {
        this.destroys += 1;
        respond(this.script.timing, () => done(PluginEventResult.error(event.id, new Error("destroy failed"))));
    }
}

const queryEvent = (): DbPluginQueryEvent<InferRoot<typeof schema>, Row> => ({
    id: "query",
    operation: new Query(QueryOptionsCollection.EMPTY<Row>(), schema),
    schemas: new SchemaCollection(),
    source: "property",
    action: "query" as const,
    explain: false,
    executedQueries: [],
});

const persistEvent = (): DbPluginBulkPersistEvent => ({
    id: "persist",
    operation: new BulkPersistChanges(),
    schemas: new SchemaCollection(),
    source: "property",
    action: "persist",
});

const destroyEvent = (): DbPluginEvent => ({
    id: "destroy",
    schemas: new SchemaCollection(),
    source: "property",
    action: "destroy",
});

const read = async (plugin: RetryDbPlugin) => {
    const received: PluginEventResultType<ITranslatedValue<Row>>[] = [];

    plugin.query(queryEvent(), result => { received.push(result); });
    await jest.runAllTimersAsync();

    return received;
};

const scriptArbitrary: fc.Arbitrary<Script> = fc.record({
    failures: fc.integer({ min: 0, max: 12 }),
    timing: fc.constantFrom<Timing>("sync", "microtask"),
});

const attemptsArbitrary = fc.integer({ min: -2, max: 8 });

const delayArbitrary = fc.func(fc.integer({ min: -5, max: 40 }));

const expectedCalls = (failures: number, attempts: number) => Math.min(failures + 1, Math.max(1, attempts));

const ascending = (from: number, to: number): number[] =>
    Array.from({ length: Math.max(0, to - from + 1) }, (_, offset) => from + offset);

describe("RetryDbPlugin properties", () => {
    beforeEach(() => {
        jest.useFakeTimers({ doNotFake: ["queueMicrotask"] });
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it("calls a failing read at most the configured number of attempts and reports the last outcome", async () => {
        await fc.assert(
            fc.asyncProperty(scriptArbitrary, attemptsArbitrary, fc.option(delayArbitrary, { nil: undefined }), async (script, attempts, delayMs) => {
                const inner = new ScriptedPlugin(script);

                const received = await read(new RetryDbPlugin(inner, { attempts, ...(delayMs == null ? {} : { delayMs }) }));

                const calls = expectedCalls(script.failures, attempts);
                const lastError = inner.queryErrors[calls - 1];
                expect(inner.queryEvents).toHaveLength(calls);
                expect(received).toEqual([
                    lastError == null
                        ? PluginEventResult.success("query")
                        : PluginEventResult.error("query", lastError),
                ]);
            }),
        );
    });

    it("hands every attempt the same query event", async () => {
        await fc.assert(
            fc.asyncProperty(scriptArbitrary, attemptsArbitrary, async (script, attempts) => {
                const inner = new ScriptedPlugin(script);
                const plugin = new RetryDbPlugin(inner, { attempts, delayMs: () => 0 });
                const event = queryEvent();

                plugin.query(event, () => undefined);
                await jest.runAllTimersAsync();

                expect(new Set(inner.queryEvents)).toEqual(new Set([event]));
            }),
        );
    });

    it("asks for a delay before each retry and for nothing else", async () => {
        await fc.assert(
            fc.asyncProperty(scriptArbitrary, attemptsArbitrary, async (script, attempts) => {
                const asked: number[] = [];
                const delayMs = (attempt: number) => {
                    asked.push(attempt);
                    return 0;
                };

                await read(new RetryDbPlugin(new ScriptedPlugin(script), { attempts, delayMs }));

                expect(asked).toEqual(ascending(2, expectedCalls(script.failures, attempts)));
            }),
        );
    });

    it("stops retrying at the first attempt shouldRetry declines", async () => {
        await fc.assert(
            fc.asyncProperty(
                scriptArbitrary,
                attemptsArbitrary,
                fc.integer({ min: 1, max: 10 }),
                async (script, attempts, declineAt) => {
                    const inner = new ScriptedPlugin(script);
                    const asked: number[] = [];
                    await read(new RetryDbPlugin(inner, {
                        attempts,
                        delayMs: () => 0,
                        shouldRetry: (_error, attempt) => {
                            asked.push(attempt);
                            return attempt < declineAt;
                        },
                    }));

                    const calls = Math.min(expectedCalls(script.failures, attempts), declineAt);
                    expect(inner.queryEvents).toHaveLength(calls);
                    expect(asked).toEqual(ascending(1, Math.min(calls, script.failures, Math.max(1, attempts) - 1)));
                },
            ),
        );
    });

    it("never retries a write, whatever the write reports", async () => {
        await fc.assert(
            fc.asyncProperty(
                scriptArbitrary,
                attemptsArbitrary,
                fc.constantFrom<WriteOutcome>("success", "partial", "error"),
                async (script, attempts, outcome) => {
                    const inner = new ScriptedPlugin(script, outcome);
                    const plugin = new RetryDbPlugin(inner, { attempts, delayMs: () => 0 });
                    const event = persistEvent();
                    const received: PluginEventPartialResultType<BulkPersistResult>[] = [];

                    plugin.bulkPersist(event, result => { received.push(result); });
                    await jest.runAllTimersAsync();

                    expect(inner.persists).toBe(1);
                    expect(received).toEqual([writeResult(event.id, outcome)]);
                },
            ),
        );
    });

    it("never retries a destroy", async () => {
        await fc.assert(
            fc.asyncProperty(scriptArbitrary, attemptsArbitrary, async (script, attempts) => {
                const inner = new ScriptedPlugin(script);
                const plugin = new RetryDbPlugin(inner, { attempts, delayMs: () => 0 });
                const received: PluginEventResultType<never>[] = [];

                plugin.destroy(destroyEvent(), result => { received.push(result); });
                await jest.runAllTimersAsync();

                expect(inner.destroys).toBe(1);
                expect(received).toHaveLength(1);
            }),
        );
    });
});
