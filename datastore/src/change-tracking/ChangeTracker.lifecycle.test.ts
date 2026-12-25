import { describe, expect, it } from "@jest/globals";
import { SchemaPersistChanges, SchemaPersistResult } from "@routier/core/collections";
import { ResultType } from "@routier/core/results";
import { CompiledSchema, InferType, s } from "@routier/core/schema";
import { resolveSoftDelete } from "../collection-builder/softDelete";
import { ChangeTracker } from "./ChangeTracker";

const rowSchema = s.define("tracker_lifecycle_row", {
    id: s.string().key(),
    text: s.string(),
}).compile();

const identitySchema = s.define("tracker_lifecycle_identity", {
    id: s.number().key().identity(),
    text: s.string(),
}).compile();

const softSchema = s.define("tracker_lifecycle_soft", {
    id: s.string().key(),
    deletedAt: s.date().nullable(),
}).compile();

const throwingSchema = s.define("tracker_lifecycle_throwing", {
    id: s.string().key(),
}).modify(x => ({
    broken: x.computed((): string => { throw new Error("computed failed"); }),
})).compile();

type RowRoot = typeof rowSchema extends CompiledSchema<infer T> ? T : never;
type IdentityRoot = typeof identitySchema extends CompiledSchema<infer T> ? T : never;
type SoftRoot = typeof softSchema extends CompiledSchema<infer T> ? T : never;
type ThrowingRoot = typeof throwingSchema extends CompiledSchema<infer T> ? T : never;
type Row = InferType<RowRoot>;

const row = (id: string, text = "hello"): Row => ({ id, text });

const rowTracker = () => new ChangeTracker<RowRoot>(rowSchema);

const tagValues = <T extends {}>(tracker: ChangeTracker<T>) => [...tracker.tags.get().values()];

const capture = <T>() => {
    const results: ResultType<T>[] = [];
    return { results, done: (result: ResultType<T>) => { results.push(result); } };
};

const addedRows = (tracker: ChangeTracker<RowRoot>, tag: string | null) => {
    const { results, done } = capture<Row[]>();
    tracker.add([row("a")], tag, done);
    const [result] = results;
    return result?.ok === "success" ? result.data : [];
};

describe("ChangeTracker add", () => {
    it("tags every added row when a tag is given", () => {
        const tracker = rowTracker();

        addedRows(tracker, "added");

        expect(tagValues(tracker)).toEqual(["added"]);
    });

    it("records no tag for an add without one", () => {
        const tracker = rowTracker();

        addedRows(tracker, null);

        expect(tagValues(tracker)).toEqual([]);
    });

    it("enriches added rows for proxy tracking by default", () => {
        const [added] = addedRows(rowTracker(), null);

        expect(added != null && Reflect.has(added, "__tracking__")).toBe(true);
    });

    it("reports an add that cannot be enriched as an error", () => {
        const tracker = new ChangeTracker<ThrowingRoot>(throwingSchema);
        const { results, done } = capture<InferType<ThrowingRoot>[]>();

        tracker.add([{ id: "a" }], null, done);

        expect(results.map(result => result.ok)).toEqual(["error"]);
    });
});

describe("ChangeTracker remove", () => {
    it("records no tag for a removal without one", () => {
        const tracker = rowTracker();

        tracker.remove([tracker.resolve(row("a"), null)], null, () => undefined);

        expect(tagValues(tracker)).toEqual([]);
    });

    const softTracker = () => {
        const tracker = new ChangeTracker<SoftRoot>(softSchema);
        tracker.enableSoftDelete(resolveSoftDelete(softSchema, x => x.deletedAt));
        return tracker;
    };

    it.each([
        ["a tag", "removed", ["removed"]],
        ["no tag", null, []],
    ])("tags a soft-deleted row given %s accordingly", (_, tag, expected) => {
        const tracker = softTracker();

        tracker.remove([tracker.resolve({ id: "a", deletedAt: null }, null)], tag, () => undefined);

        expect(tagValues(tracker)).toEqual(expected);
    });

    it("reports a soft delete whose stamp fails as an error", () => {
        const tracker = new ChangeTracker<SoftRoot>(softSchema);
        tracker.enableSoftDelete({ ...resolveSoftDelete(softSchema, x => x.deletedAt), stamp: () => { throw new Error("stamp failed"); } });
        const { results, done } = capture<InferType<SoftRoot>[]>();

        tracker.remove([tracker.resolve({ id: "a", deletedAt: null }, null)], null, done);

        expect(results.map(result => result.ok)).toEqual(["error"]);
    });
});

describe("ChangeTracker bulk enrichment", () => {
    const rows = [row("a", "first"), row("b", "second")];

    it("yields one enriched instance per entity", () => {
        expect([...rowTracker().instance(rows, "proxy")]).toEqual(rows);
    });

    it("postprocesses every entity in order", () => {
        expect(rowTracker().postprocess(rows, "immutable")).toEqual(rows);
    });

    it("enriches every entity in order", () => {
        expect(rowTracker().enrich(rows, "proxy")).toEqual(rows);
    });
});

describe("ChangeTracker merge of an unknown addition", () => {
    const mergeUnknownAdd = () => {
        const tracker = rowTracker();
        tracker.resolve(row("attached"), null);
        const persisted = new SchemaPersistResult<RowRoot>();
        persisted.adds.push(row("stranger"));
        return () => tracker.mergeChanges(persisted, new SchemaPersistChanges<RowRoot>());
    };

    it("explains that the returned addition was not found", () => {
        expect(mergeUnknownAdd()).toThrow(/Cannot find internal addition/);
    });

    it("lists the attached documents in the explanation", () => {
        expect(mergeUnknownAdd()).toThrow(/Canonical Documents: \[\s*\[\s*"attached"/);
    });
});

describe("ChangeTracker identity rows across a save", () => {
    const savedThroughFirstGeneration = () => {
        const tracker = new ChangeTracker<IdentityRoot>(identitySchema);
        const { results, done } = capture<InferType<IdentityRoot>[]>();
        tracker.add([{ text: "first" }], null, done, "immutable");
        const [result] = results;
        const first = result?.ok === "success" ? result.data[0] : undefined;
        if (first == null) {
            throw new Error("add failed");
        }
        tracker.updateImmutable(first, { text: "second" });
        const sent = new SchemaPersistChanges<IdentityRoot>();
        sent.adds = tracker.prepareAdditions();
        const persisted = new SchemaPersistResult<IdentityRoot>();
        persisted.adds.push({ id: 7, text: "second" });
        tracker.mergeChanges(persisted, sent);
        return { tracker, first };
    };

    it("resolves the pre-save reference to the saved row", () => {
        const { tracker, first } = savedThroughFirstGeneration();

        expect(tracker.currentOf(first)?.id).toBe(7);
    });

    it("still resolves the pre-save reference after changes are cleared", () => {
        const { tracker, first } = savedThroughFirstGeneration();

        tracker.clearChanges();

        expect(tracker.currentOf(first)?.id).toBe(7);
    });

    it("updates the saved row through the pre-save reference", () => {
        const { tracker, first } = savedThroughFirstGeneration();

        expect(tracker.updateImmutable(first, { text: "third" })).toEqual({ id: 7, text: "third" });
    });
});

describe("ChangeTracker currentOf", () => {
    it("returns nothing for a row that is not attached", () => {
        expect(rowTracker().currentOf(row("missing"))).toBeUndefined();
    });
});
