import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { IDbPlugin } from "@routier/core";
import { s } from "@routier/core/schema";
import { DataStore } from "@routier/datastore";
import {
    andTrue,
    compareRows,
    conjoin,
    conjunctsArbitrary,
    not,
    Predicate,
    QUERY_ROW_CATALOG,
    queryPredicateArbitrary,
    QueryRow,
    queryRowsArbitrary,
    SortField,
    SortKey,
    sortKeysArbitrary,
    windowArbitrary,
    withSource,
} from "./arbitraries/query";

export const queryPropertySchema = s.define("query_property_rows", {
    id: s.string().key(),
    group: s.string(),
    score: s.number(),
    rank: s.number().nullable(),
    label: s.string(),
}).compile();

class QueryPropertyStore extends DataStore {
    rows = this.collection(queryPropertySchema).proxy().create();
}

type Rows = QueryPropertyStore["rows"];
type Query = ReturnType<Rows["where"]>;

const SELECTORS: Record<SortField, (row: QueryRow) => string | number | null> = {
    group: withSource((row: QueryRow) => row.group, "r => r.group"),
    score: withSource((row: QueryRow) => row.score, "r => r.score"),
    rank: withSource((row: QueryRow) => row.rank, "r => r.rank"),
    label: withSource((row: QueryRow) => row.label, "r => r.label"),
};

const toFilter = (predicate: Predicate<QueryRow>) => withSource((row: QueryRow) => predicate.test(row), `r => ${predicate.source}`);

const project = (rows: readonly QueryRow[]): QueryRow[] =>
    rows.map(row => ({ id: row.id, group: row.group, score: row.score, rank: row.rank, label: row.label }));

const idsOf = (rows: readonly QueryRow[]): string[] => rows.map(row => row.id).sort();

const sorted = (query: Query, keys: readonly SortKey[]): Query =>
    keys.reduce((current, key) => key.descending ? current.sortDescending(SELECTORS[key.field]) : current.sort(SELECTORS[key.field]), query);

const ordered = (rows: Rows, predicate: Predicate<QueryRow>, keys: readonly SortKey[]) => sorted(rows.where(toFilter(predicate)), keys).cursor(null);

const withStore = async (factory: () => IDbPlugin, rows: readonly QueryRow[], run: (rows: Rows) => Promise<void>): Promise<void> => {
    const store = new QueryPropertyStore(factory());

    try {
        if (rows.length > 0) {
            await store.rows.addAsync(...rows.map(row => ({ ...row })));
            await store.saveChangesAsync();
        }

        await run(store.rows);
    } finally {
        await store.destroyAsync();
    }
};

const filteredIds = async (rows: Rows, predicate: Predicate<QueryRow>): Promise<string[]> =>
    idsOf(await rows.where(toFilter(predicate)).toArrayAsync());

const readPages = async (query: () => Query, size: number, limit: number): Promise<QueryRow[]> => {
    const read: QueryRow[] = [];
    let cursor: QueryRow | null = null;

    for (let page = 0; page <= limit; page++) {
        const rows: QueryRow[] = await query().cursor(cursor).take(size).toArrayAsync();
        const last = rows.at(-1);

        if (last == null) {
            return read;
        }

        read.push(...project(rows));
        cursor = last;
    }

    throw new Error(`cursor paging did not end after ${limit} pages`);
};

const permutedConjuncts = conjunctsArbitrary(QUERY_ROW_CATALOG).chain(parts =>
    fc.tuple(fc.constant(parts), fc.shuffledSubarray(parts, { minLength: parts.length, maxLength: parts.length })));

export function describeQueryProperties(name: string, factory: () => IDbPlugin): void {
    describe(`query properties: ${name}`, () => {
        it("filters exactly like Array.prototype.filter", async () => {
            await fc.assert(fc.asyncProperty(queryRowsArbitrary, queryPredicateArbitrary, async (rows, predicate) => {
                await withStore(factory, rows, async collection => {
                    expect(await filteredIds(collection, predicate)).toEqual(idsOf(rows.filter(predicate.test)));
                });
            }));
        });

        it("returns the same rows after `&& true` is added to a filter", async () => {
            await fc.assert(fc.asyncProperty(queryRowsArbitrary, queryPredicateArbitrary, async (rows, predicate) => {
                await withStore(factory, rows, async collection => {
                    expect(await filteredIds(collection, andTrue(predicate))).toEqual(await filteredIds(collection, predicate));
                });
            }));
        });

        it("returns the same rows under a double negation", async () => {
            await fc.assert(fc.asyncProperty(queryRowsArbitrary, queryPredicateArbitrary, async (rows, predicate) => {
                await withStore(factory, rows, async collection => {
                    expect(await filteredIds(collection, not(not(predicate)))).toEqual(await filteredIds(collection, predicate));
                });
            }));
        });

        it("returns the same rows whatever the order of the top-level conjuncts", async () => {
            await fc.assert(fc.asyncProperty(queryRowsArbitrary, permutedConjuncts, async (rows, [parts, reordered]) => {
                await withStore(factory, rows, async collection => {
                    expect(await filteredIds(collection, conjoin(reordered))).toEqual(await filteredIds(collection, conjoin(parts)));
                });
            }));
        });

        it("sorts the filtered rows like the reference, with the key breaking ties", async () => {
            await fc.assert(fc.asyncProperty(queryRowsArbitrary, queryPredicateArbitrary, sortKeysArbitrary, async (rows, predicate, keys) => {
                await withStore(factory, rows, async collection => {
                    const actual = await ordered(collection, predicate, keys).toArrayAsync();

                    expect(project(actual)).toEqual(rows.filter(predicate.test).sort(compareRows(keys)));
                });
            }));
        });

        it("returns a prefix of the full sort for take(n)", async () => {
            await fc.assert(fc.asyncProperty(queryRowsArbitrary, queryPredicateArbitrary, sortKeysArbitrary, windowArbitrary, async (rows, predicate, keys, window) => {
                await withStore(factory, rows, async collection => {
                    const full = project(await ordered(collection, predicate, keys).toArrayAsync());
                    const taken = project(await ordered(collection, predicate, keys).take(window.take).toArrayAsync());

                    expect(taken).toEqual(full.slice(0, window.take));
                });
            }));
        });

        it("returns the slice of the full sort for skip(a).take(b)", async () => {
            await fc.assert(fc.asyncProperty(queryRowsArbitrary, queryPredicateArbitrary, sortKeysArbitrary, windowArbitrary, async (rows, predicate, keys, window) => {
                await withStore(factory, rows, async collection => {
                    const full = project(await ordered(collection, predicate, keys).toArrayAsync());
                    const windowed = project(await ordered(collection, predicate, keys).skip(window.skip).take(window.take).toArrayAsync());

                    expect(windowed).toEqual(full.slice(window.skip, window.skip + window.take));
                });
            }));
        });

        it("reads pages with cursor() that join into the full sorted, filtered result", async () => {
            const pageSize = fc.integer({ min: 1, max: 5 });

            await fc.assert(fc.asyncProperty(queryRowsArbitrary, queryPredicateArbitrary, sortKeysArbitrary, pageSize, async (rows, predicate, keys, size) => {
                await withStore(factory, rows, async collection => {
                    const pages = await readPages(() => sorted(collection.where(toFilter(predicate)), keys), size, rows.length + 1);

                    expect(pages).toEqual(rows.filter(predicate.test).sort(compareRows(keys)));
                });
            }));
        });
    });
}
