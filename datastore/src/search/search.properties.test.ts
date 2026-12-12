import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { uuidv4 } from "@routier/core";
import { s } from "@routier/core/schema";
import { MemoryPlugin } from "@routier/memory-plugin";
import {
    recasedArbitrary,
    SearchDocument,
    searchDocumentsArbitrary,
    searchOptionsArbitrary,
    searchQueryWordsArbitrary,
    SearchTokenizeOptions,
} from "@routier/test-utils/arbitraries/search";
import { DataStore } from "../DataStore";
import { tokenize } from "./tokenize";

const documentSchema = s.define("search_property_documents", {
    id: s.string().key(),
    title: s.string().searchable(),
    body: s.string().searchable(),
}).compile();

type Field = "title" | "body";
type Match = "all" | "any";
type Scope = { readonly fields: readonly Field[]; readonly selector: ((document: SearchDocument) => string) | null };
type Hit = { id: string; score: number };

const EVERY_FIELD: Scope = { fields: ["title", "body"], selector: null };

const SCOPES: readonly Scope[] = [
    EVERY_FIELD,
    { fields: ["title"], selector: (x: SearchDocument) => x.title },
    { fields: ["body"], selector: (x: SearchDocument) => x.body },
];

const storeFor = (options: SearchTokenizeOptions) => {
    class SearchStore extends DataStore {
        documents = this.collection(documentSchema).fullTextSearch(options).proxy().create();
    }

    return new SearchStore(new MemoryPlugin(`search-properties-${uuidv4()}`));
};

type SearchStore = ReturnType<typeof storeFor>;

const seeded = async (documents: readonly SearchDocument[], options: SearchTokenizeOptions, run: (store: SearchStore) => Promise<void>) => {
    const store = storeFor(options);

    try {
        if (documents.length > 0) {
            await store.documents.addAsync(...documents.map(document => ({ ...document })));
            await store.saveChangesAsync();
        }

        await run(store);
    } finally {
        await store.destroyAsync();
    }
};

const occurrences = (text: string, term: string, options: SearchTokenizeOptions): number =>
    tokenize(text, options).filter(token => token === term).length;

const scan = (documents: readonly SearchDocument[], query: string, options: SearchTokenizeOptions, match: Match, scope: Scope): Hit[] => {
    const terms = [...new Set(tokenize(query, options))];

    if (terms.length === 0) {
        return [];
    }

    return documents.flatMap(document => {
        const counts = terms.map(term => scope.fields.reduce((sum, field) => sum + occurrences(document[field], term, options), 0));
        const matched = counts.filter(count => count > 0).length;
        const qualifies = match === "all" ? matched === terms.length : matched > 0;

        return qualifies ? [{ id: document.id, score: counts.reduce((sum, count) => sum + count, 0) }] : [];
    }).sort((left, right) => right.score - left.score || (left.id < right.id ? -1 : 1));
};

const search = async (store: SearchStore, query: string, match: Match, scope: Scope): Promise<Hit[]> => {
    const queryable = scope.selector == null
        ? store.documents.search(query, { match })
        : store.documents.search(scope.selector, query, { match });
    const hits = await queryable.toArrayAsync();

    return hits.map(hit => ({ id: hit.id, score: hit.score }));
};

const matchArbitrary = fc.constantFrom<Match>("all", "any");
const scopeArbitrary = fc.constantFrom(...SCOPES);

const lowercasing = searchOptionsArbitrary.map(options => ({ ...options, lowercase: true }));

describe("search against a plain token scan", () => {
    it("returns the documents, scores and order a scan with the same tokenize gives", async () => {
        await fc.assert(fc.asyncProperty(searchDocumentsArbitrary, searchOptionsArbitrary, searchQueryWordsArbitrary, matchArbitrary, scopeArbitrary, async (documents, options, words, match, scope) => {
            await seeded(documents, options, async store => {
                const query = words.join(" ");

                expect(await search(store, query, match, scope)).toEqual(scan(documents, query, options, match, scope));
            });
        }));
    });
});

describe("search metamorphic relations", () => {
    it("returns the same hits whatever the order of the query words", async () => {
        const reordered = searchQueryWordsArbitrary.chain(words =>
            fc.tuple(fc.constant(words), fc.shuffledSubarray(words, { minLength: words.length, maxLength: words.length })));

        await fc.assert(fc.asyncProperty(searchDocumentsArbitrary, searchOptionsArbitrary, reordered, matchArbitrary, async (documents, options, [words, shuffled], match) => {
            await seeded(documents, options, async store => {
                expect(await search(store, shuffled.join(" "), match, EVERY_FIELD)).toEqual(await search(store, words.join(" "), match, EVERY_FIELD));
            });
        }));
    });

    it("returns the same hits when a lowercasing index is queried in another case", async () => {
        const recased = searchQueryWordsArbitrary.map(words => words.join(" ")).chain(query => fc.tuple(fc.constant(query), recasedArbitrary(query)));

        await fc.assert(fc.asyncProperty(searchDocumentsArbitrary, lowercasing, recased, matchArbitrary, async (documents, options, [query, changed], match) => {
            await seeded(documents, options, async store => {
                expect(await search(store, changed, match, EVERY_FIELD)).toEqual(await search(store, query, match, EVERY_FIELD));
            });
        }));
    });

    it("returns the same hits when a lowercasing index holds the documents in another case", async () => {
        const recasedDocuments = searchDocumentsArbitrary.chain(documents => fc.tuple(
            fc.constant(documents),
            fc.tuple(...documents.map(document => fc.tuple(recasedArbitrary(document.title), recasedArbitrary(document.body))
                .map(([title, body]): SearchDocument => ({ id: document.id, title, body })))),
        ));

        await fc.assert(fc.asyncProperty(recasedDocuments, lowercasing, searchQueryWordsArbitrary, matchArbitrary, async ([documents, changed], options, words, match) => {
            const query = words.join(" ");
            let expected: Hit[] = [];

            await seeded(documents, options, async store => {
                expected = await search(store, query, match, EVERY_FIELD);
            });

            await seeded(changed, options, async store => {
                expect(await search(store, query, match, EVERY_FIELD)).toEqual(expected);
            });
        }));
    });
});
