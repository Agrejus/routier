import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { BulkPersistChanges, SchemaCollection } from "@routier/core/collections";
import { toExpression } from "@routier/core/expressions";
import { DbPluginQueryEvent, Query, QueryOptionsCollection } from "@routier/core/plugins";
import { CompiledSchema, InferType, SubscriptionChanges, s } from "@routier/core/schema";
import { logger, uuid } from "@routier/core/utilities";
import { MemoryPlugin } from "@routier/memory-plugin";
import { DataBridge } from "./DataBridge";

const schema = s.define("data_bridge_rows", {
    id: s.string().key(),
    label: s.string(),
}).compile();

type Def = typeof schema extends CompiledSchema<infer T> ? T : never;
type Row = InferType<Def>;

const controllers: AbortController[] = [];

afterEach(() => {
    jest.restoreAllMocks();
    for (const controller of controllers.splice(0)) {
        controller.abort();
    }
});

const until = async (check: () => boolean): Promise<void> => {
    const giveUpAt = Date.now() + 2000;
    while (!check() && Date.now() < giveUpAt) {
        await new Promise(resolve => setTimeout(resolve, 5));
    }
};

const pause = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 30));

const eventFor = (filter: ((row: Row) => boolean) | null): DbPluginQueryEvent<Def, Row> => {
    const options = new QueryOptionsCollection<Row>();
    if (filter != null) {
        options.add("filter", { filter, expression: toExpression(schema, filter) });
    }
    return {
        id: uuid(8),
        schemas: new SchemaCollection().set(schema.id, schema),
        source: "test",
        action: "query",
        operation: new Query<Def, Row>(options, schema),
        explain: false,
        executedQueries: [],
    };
};

const changes = (partial: Partial<SubscriptionChanges<Def>>): SubscriptionChanges<Def> => ({ adds: [], updates: [], removals: [], unknown: [], ...partial });

type Delivery = { readonly ok: string; readonly reports: number };

const subscribed = (filter: ((row: Row) => boolean) | null, membership?: () => ReadonlySet<string> | null) => {
    const plugin = new MemoryPlugin(`data-bridge-${uuid(8)}`);
    const controller = new AbortController();
    controllers.push(controller);
    const bridge = DataBridge.create(plugin, schema, controller.signal);
    const event = eventFor(filter);
    const deliveries: Delivery[] = [];
    bridge.subscribe(event, (result, dispatched) => deliveries.push({ ok: result.ok, reports: dispatched.executedQueries.length }), membership);
    const sender = schema.createSubscription(controller.signal, plugin.databaseName);
    return { bridge, event, deliveries, send: (message: SubscriptionChanges<Def>) => sender.send(message) };
};

const matches = (row: Row): boolean => row.label === "match";
const explosive = (row: Row): boolean => {
    if (row.label === "boom") {
        throw new Error("filter failed");
    }
    return row.label === "match";
};
const matching: Row = { id: "m", label: "match" };
const other: Row = { id: "o", label: "other" };
const another: Row = { id: "x", label: "other" };

describe("DataBridge filtered subscription", () => {
    it("re-queries when a changed row matches the filter", async () => {
        const { deliveries, send } = subscribed(matches);

        send(changes({ adds: [matching] }));
        await until(() => deliveries.length > 0);

        expect(deliveries.map(delivery => delivery.ok)).toEqual(["success"]);
    });

    it.each([
        { name: "an add", message: changes({ adds: [other] }) },
        { name: "an update", message: changes({ updates: [other] }) },
        { name: "a removal", message: changes({ removals: [other] }) },
        { name: "an unknown change", message: changes({ unknown: [other] }) },
    ])("does not re-query for $name outside the filter", async ({ message }) => {
        const { deliveries, send } = subscribed(matches);

        send(message);
        await pause();

        expect(deliveries).toEqual([]);
    });

    it("re-queries when the message carries no changes", async () => {
        const { deliveries, send } = subscribed(matches);

        send(changes({}));
        await until(() => deliveries.length > 0);

        expect(deliveries).toHaveLength(1);
    });

    it("re-queries when any changed row was in the last delivered result", async () => {
        const { deliveries, send } = subscribed(matches, () => new Set(["o"]));

        send(changes({ updates: [another, other] }));
        await until(() => deliveries.length > 0);

        expect(deliveries).toHaveLength(1);
    });

    it("re-queries a matching change when membership is unknown", async () => {
        const { deliveries, send } = subscribed(matches, () => null);

        send(changes({ adds: [matching] }));
        await until(() => deliveries.length > 0);

        expect(deliveries).toHaveLength(1);
    });

    it("delivers the error when the filter cannot be evaluated on a changed row", async () => {
        jest.spyOn(logger, "warn").mockImplementation(() => undefined);
        const { deliveries, send } = subscribed(explosive);

        send(changes({ adds: [{ id: "b", label: "boom" }] }));
        await until(() => deliveries.length > 0);

        expect(deliveries.map(delivery => delivery.ok)).toEqual(["error"]);
    });
});

describe("DataBridge dispatch", () => {
    it("gives each re-query its own report list", async () => {
        const { event, deliveries, send } = subscribed(null);

        send(changes({}));
        await until(() => deliveries.length > 0);

        expect({ reports: deliveries.map(delivery => delivery.reports), planned: event.executedQueries }).toEqual({ reports: [1], planned: [] });
    });

    it("persists through the plugin", async () => {
        const { bridge, event } = subscribed(null);
        const operation = new BulkPersistChanges();
        operation.resolve<Def>(schema.id).adds.push({ id: "m", label: "match" });
        const persisted: number[] = [];

        bridge.bulkPersist({ id: uuid(8), schemas: event.schemas, source: "test", action: "persist", operation }, result => persisted.push(result.ok === "success" ? result.data.aggregate.adds : -1));
        await until(() => persisted.length > 0);

        expect(persisted).toEqual([1]);
    });
});
