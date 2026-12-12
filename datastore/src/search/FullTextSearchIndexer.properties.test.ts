import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { uuidv4 } from "@routier/core";
import { s } from "@routier/core/schema";
import { MemoryPlugin } from "@routier/memory-plugin";
import {
    SearchDocument,
    searchDocumentsArbitrary,
    searchOptionsArbitrary,
    searchTextArbitrary,
    SearchTokenizeOptions,
} from "@routier/test-utils/arbitraries/search";
import { DataStore } from "../DataStore";
import { tokenize } from "./tokenize";

const documentSchema = s.define("indexer_property_documents", {
    id: s.string().key(),
    title: s.string().searchable(),
    body: s.string().searchable(),
}).compile();

const INDEX_NAME = "indexer_property_documents-search-index";

const indexSchema = s.define(INDEX_NAME, {
    _id: s.string().key(),
    term: s.string(),
    field: s.string(),
    sourceId: s.string(),
    frequency: s.number(),
    documentType: s.string(),
}).compile();

type Edit = { kind: "keep" } | { kind: "remove" } | { kind: "update"; title: string; body: string };
type Damage = "keep" | "drop" | "stale";

const FIELDS = ["title", "body"] as const;

const storesOver = (options: SearchTokenizeOptions) => {
    const name = `indexer-properties-${uuidv4()}`;

    class Indexed extends DataStore {
        documents = this.collection(documentSchema).fullTextSearch(options).proxy().create();
    }

    class Unindexed extends DataStore {
        documents = this.collection(documentSchema).proxy().create();
    }

    class IndexReader extends DataStore {
        rows = this.collection(indexSchema).proxy().create();
    }

    return {
        indexed: new Indexed(new MemoryPlugin(name)),
        unindexed: new Unindexed(new MemoryPlugin(name)),
        reader: new IndexReader(new MemoryPlugin(name)),
    };
};

type Stores = ReturnType<typeof storesOver>;

const withStores = async (options: SearchTokenizeOptions, run: (stores: Stores) => Promise<void>) => {
    const stores = storesOver(options);

    try {
        await run(stores);
    } finally {
        await stores.indexed.destroyAsync();
    }
};

const scannedIndex = (documents: readonly SearchDocument[], options: SearchTokenizeOptions): string[] => documents.flatMap(document =>
    FIELDS.flatMap(field => {
        const frequencies = new Map<string, number>();

        for (const token of tokenize(document[field], options)) {
            frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
        }

        return [...frequencies].map(([term, frequency]) => `${term}|${field}|${document.id}=${frequency}`);
    })).sort();

const storedIndex = async (stores: Stores): Promise<string[]> =>
    (await stores.reader.rows.toArrayAsync()).map(row => `${row._id}=${row.frequency}`).sort();

const editArbitrary: fc.Arbitrary<Edit> = fc.oneof(
    fc.constant<Edit>({ kind: "keep" }),
    fc.constant<Edit>({ kind: "remove" }),
    fc.record({ title: searchTextArbitrary, body: searchTextArbitrary }).map((text): Edit => ({ kind: "update", ...text })),
);

const editedArbitrary = searchDocumentsArbitrary.chain(documents =>
    fc.tuple(fc.constant(documents), fc.array(editArbitrary, { minLength: documents.length, maxLength: documents.length })));

const applied = (documents: readonly SearchDocument[], edits: readonly Edit[]): SearchDocument[] => documents.flatMap((document, index) => {
    const edit = edits[index];

    if (edit?.kind === "remove") {
        return [];
    }

    return edit?.kind === "update" ? [{ id: document.id, title: edit.title, body: edit.body }] : [document];
});

const save = async (stores: Stores, documents: readonly SearchDocument[]) => {
    if (documents.length > 0) {
        await stores.indexed.documents.addAsync(...documents.map(document => ({ ...document })));
        await stores.indexed.saveChangesAsync();
    }
};

const edit = async (stores: Stores, edits: readonly Edit[], documents: readonly SearchDocument[]) => {
    const stored = await stores.indexed.documents.toArrayAsync();
    const byId = new Map(stored.map(entity => [entity.id, entity]));

    for (const [index, document] of documents.entries()) {
        const change = edits[index];
        const entity = byId.get(document.id);

        if (entity == null || change == null || change.kind === "keep") {
            continue;
        }

        if (change.kind === "remove") {
            await stores.indexed.documents.removeAsync(entity);
            continue;
        }

        entity.title = change.title;
        entity.body = change.body;
    }

    await stores.indexed.saveChangesAsync();
};

const damage = async (stores: Stores, damages: readonly Damage[], bogus: number) => {
    const rows = (await stores.reader.rows.toArrayAsync()).sort((left, right) => left._id < right._id ? -1 : 1);
    const dropped = rows.filter((_, index) => damages[index] === "drop");
    const stale = rows.filter((_, index) => damages[index] === "stale");

    for (const row of stale) {
        row.frequency += 1;
    }

    if (dropped.length > 0) {
        await stores.reader.rows.removeAsync(...dropped);
    }

    const invented = Array.from({ length: bogus }, (_, index) => ({
        _id: `zz${index}|title|nobody`, term: `zz${index}`, field: "title", sourceId: "nobody", frequency: 1, documentType: INDEX_NAME,
    }));

    if (invented.length > 0) {
        await stores.reader.rows.addAsync(...invented);
    }

    await stores.reader.saveChangesAsync();

    return { missing: dropped.length, stale: stale.length, extra: bogus };
};

describe("the search index against a plain token scan", () => {
    it("holds exactly the scanned rows after documents are added, updated and removed", async () => {
        await fc.assert(fc.asyncProperty(editedArbitrary, searchOptionsArbitrary, async ([documents, edits], options) => {
            await withStores(options, async stores => {
                await save(stores, documents);
                await edit(stores, edits, documents);

                expect(await storedIndex(stores)).toEqual(scannedIndex(applied(documents, edits), options));
            });
        }));
    });

    it("rebuilds the scanned rows over documents written without an index", async () => {
        await fc.assert(fc.asyncProperty(searchDocumentsArbitrary, searchOptionsArbitrary, async (documents, options) => {
            await withStores(options, async stores => {
                if (documents.length > 0) {
                    await stores.unindexed.documents.addAsync(...documents.map(document => ({ ...document })));
                    await stores.unindexed.saveChangesAsync();
                }

                const expected = scannedIndex(documents, options);
                const drift = await stores.indexed.documents.fullTextSearch.check();
                const summary = await stores.indexed.documents.fullTextSearch.rebuild();

                expect({ missing: drift.missing, extra: drift.extra, stale: drift.stale }).toEqual({ missing: expected.length, extra: 0, stale: 0 });
                expect(summary).toEqual({ added: expected.length, updated: 0, removed: 0 });
                expect(await storedIndex(stores)).toEqual(expected);
            });
        }));
    });

    it("counts the drift of a damaged index and repairs exactly that much", async () => {
        const damages = fc.array(fc.constantFrom<Damage>("keep", "drop", "stale"), { maxLength: 40 });

        await fc.assert(fc.asyncProperty(searchDocumentsArbitrary, searchOptionsArbitrary, damages, fc.nat({ max: 3 }), async (documents, options, plan, bogus) => {
            await withStores(options, async stores => {
                await save(stores, documents);

                const done = await damage(stores, plan, bogus);
                const drift = await stores.indexed.documents.fullTextSearch.check();
                const summary = await stores.indexed.documents.fullTextSearch.rebuild();

                expect({ missing: drift.missing, extra: drift.extra, stale: drift.stale }).toEqual(done);
                expect(summary).toEqual({ added: done.missing, updated: done.stale, removed: done.extra });
                expect(await storedIndex(stores)).toEqual(scannedIndex(documents, options));
            });
        }));
    });
});
