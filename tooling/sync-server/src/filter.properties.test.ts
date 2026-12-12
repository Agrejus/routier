import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { Expression, toExpression } from "@routier/core/expressions";
import { DataStore } from "@routier/datastore";
import { HttpDbPlugin } from "@routier/replication-plugin";
import { Predicate, queryPredicateArbitrary, QueryRow, queryRowsArbitrary, withSource } from "@routier/test-utils/arbitraries/query";
import { queryPropertySchema } from "@routier/test-utils/queryProperties";
import { startSyncServer, SyncServer } from "./index";

const COLLECTION = queryPropertySchema.collectionName;

class RemoteStore extends DataStore {
    rows = this.collection(queryPropertySchema).proxy().create();
}

const toFilter = (predicate: Predicate<QueryRow>) => withSource((row: QueryRow) => predicate.test(row), `r => ${predicate.source}`);

describe("the server's filter against the client's closure", () => {
    let server: SyncServer;
    let store: RemoteStore;

    beforeAll(async () => {
        server = await startSyncServer();
        store = new RemoteStore(new HttpDbPlugin({ getUrl: name => server.url(name), minRequestIntervalMs: 0 }));
    });

    afterAll(async () => {
        store[Symbol.dispose]();
        await server.stop();
    });

    const remoteIds = async (rows: readonly QueryRow[], predicate: Predicate<QueryRow>): Promise<string[]> => {
        server.admin.reset();
        server.admin.seed(COLLECTION, rows.map(row => ({ ...row })));

        const found = await store.rows.where(toFilter(predicate)).toArrayAsync();

        return found.map(row => row.id).sort();
    };

    it("returns the rows the closure keeps", async () => {
        await fc.assert(fc.asyncProperty(queryRowsArbitrary, queryPredicateArbitrary, async (rows, predicate) => {
            expect(await remoteIds(rows, predicate)).toEqual(rows.filter(predicate.test).map(row => row.id).sort());
        }));
    });

    it("sends the server every filter the parser understands", async () => {
        await fc.assert(fc.asyncProperty(queryRowsArbitrary, queryPredicateArbitrary, async (rows, predicate) => {
            const parsed = Expression.isNotParsable(toExpression(queryPropertySchema, toFilter(predicate))) === false;

            await remoteIds(rows, predicate);

            expect(server.requestLog.map(entry => entry.query.filter != null)).toEqual([parsed]);
        }));
    });
});
