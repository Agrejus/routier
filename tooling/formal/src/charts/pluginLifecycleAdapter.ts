import { expect } from "@jest/globals";
import { BulkPersistChanges, SchemaCollection } from "@routier/core/collections";
import { Query, type IDbPlugin } from "@routier/core/plugins";
import { Result } from "@routier/core/results";
import { s, type InferRoot, type InferType } from "@routier/core/schema";
import { uuid } from "@routier/core/utilities";
import type { pluginLifecycleChart } from "../../charts/pluginLifecycle";
import type { EventOf, StateOf } from "./chart";
import type { ChartAdapter } from "./runPath";

const lifecycleSchema = s.define("lifecycleRows", { id: s.string().key(), name: s.string() }).compile();

type Root = InferRoot<typeof lifecycleSchema>;
type Row = InferType<typeof lifecycleSchema>;

export type PluginDatabase = {
    readonly open: () => IDbPlugin;
    readonly remove: () => Promise<void> | void;
};

type Subject = {
    database: PluginDatabase;
    plugin: IDbPlugin;
    rows: number;
    inFlight: Promise<boolean> | null;
};

const schemas = () => {
    const collection = new SchemaCollection();
    collection.set(lifecycleSchema.id, lifecycleSchema);
    return collection;
};

const countRows = (plugin: IDbPlugin): Promise<number> => new Promise((resolve, reject) => {
    plugin.query({
        id: uuid(8),
        schemas: schemas(),
        source: "lifecycleChart",
        action: "query",
        explain: false,
        executedQueries: [],
        operation: Query.EMPTY<Root, Row>(lifecycleSchema),
    }, result => {
        if (result.ok === Result.ERROR) {
            reject(result.error);
            return;
        }
        let count = 0;
        result.data.forEach(() => {
            count += 1;
        });
        resolve(count);
    });
});

const writeRow = (plugin: IDbPlugin, id: string): Promise<void> => new Promise((resolve, reject) => {
    const operation = new BulkPersistChanges();
    operation.resolve<Root>(lifecycleSchema.id).adds.push({ id, name: `row ${id}` });
    plugin.bulkPersist({ id: uuid(8), schemas: schemas(), source: "lifecycleChart", action: "persist", operation }, result => {
        if (result.ok === Result.ERROR) {
            reject(result.error);
            return;
        }
        resolve();
    });
});

const destroyPlugin = (plugin: IDbPlugin): Promise<void> => new Promise((resolve, reject) => {
    plugin.destroy({ id: uuid(8), schemas: schemas(), source: "lifecycleChart", action: "destroy" }, result => {
        if (result.ok === Result.ERROR) {
            reject(result.error);
            return;
        }
        resolve();
    });
});

const write = async (subject: Subject) => {
    subject.rows += 1;
    await writeRow(subject.plugin, `r${subject.rows}`);
};

const expectRows = async (subject: Subject, rows: number) => {
    expect(await countRows(subject.plugin)).toBe(rows);
    expect(await countRows(subject.database.open())).toBe(rows);
};

export const pluginLifecycleAdapter = (
    createDatabase: () => PluginDatabase,
): ChartAdapter<StateOf<typeof pluginLifecycleChart>, EventOf<typeof pluginLifecycleChart>, Subject> => ({
    start: () => {
        const database = createDatabase();
        return { database, plugin: database.open(), rows: 0, inFlight: null };
    },
    stop: async subject => {
        await subject.inFlight;
        await destroyPlugin(subject.plugin).catch((): void => undefined);
        await subject.database.remove();
    },
    events: {
        WRITE: write,
        START_WRITE: subject => {
            subject.inFlight = write(subject).then(() => true, () => false);
        },
        SETTLE: async subject => {
            expect(await subject.inFlight).toBe(true);
            subject.inFlight = null;
        },
        DESTROY: async subject => {
            await destroyPlugin(subject.plugin);
            await subject.inFlight;
            subject.inFlight = null;
            subject.rows = 0;
        },
    },
    states: {
        created: subject => expectRows(subject, 0),
        ready: subject => expectRows(subject, subject.rows),
        busy: subject => {
            expect(subject.inFlight).not.toBeNull();
        },
        destroyed: subject => expectRows(subject, 0),
    },
});
