import { describe, expect, it } from "@jest/globals";
import { CompiledSchema, InferType, s } from "@routier/core/schema";
import { ChangeTracker } from "./ChangeTracker";

const rowSchema = s.define("tracker_attachments_row", {
    id: s.string().key(),
    text: s.string(),
    count: s.number(),
}).compile();

const renamedSchema = s.define("tracker_attachments_renamed", {
    id: s.string().key(),
    label: s.string().from("wire_label"),
}).compile();

const nestedSchema = s.define("tracker_attachments_nested", {
    id: s.string().key(),
    nested: s.object({ value: s.string() }).nullable(),
}).compile();

const deepSchema = s.define("tracker_attachments_deep", {
    id: s.string().key(),
    a: s.object({ b: s.object({ c: s.object({ d: s.string() }) }).nullable() }),
}).compile();

type RowRoot = typeof rowSchema extends CompiledSchema<infer T> ? T : never;
type RenamedRoot = typeof renamedSchema extends CompiledSchema<infer T> ? T : never;
type NestedRoot = typeof nestedSchema extends CompiledSchema<infer T> ? T : never;
type DeepRoot = typeof deepSchema extends CompiledSchema<infer T> ? T : never;
type Row = InferType<RowRoot>;

const row = (id: string, text = "hello", count = 1): Row => ({ id, text, count });

const rowTracker = () => new ChangeTracker<RowRoot>(rowSchema);

const diffTracker = () => {
    const tracker = rowTracker();
    tracker.changeTrackingType = "diff";
    return tracker;
};

const proxied = (tracker: ChangeTracker<RowRoot>, value: Row): Row => {
    const [tracked] = tracker.enrich([value], "proxy");
    return tracker.resolve(tracked, null);
};

const onlyChange = (tracker: ChangeTracker<RowRoot>) => {
    const [change] = tracker.getAttachmentsChanges();
    return change;
};

describe("ChangeTracker attachment lookups", () => {
    it.each([
        ["an attached id", "a", true],
        ["an unknown id", "missing", false],
    ])("answers isAttachedId for %s", (_, id, expected) => {
        const tracker = rowTracker();
        tracker.resolve(row("a"), null);

        expect(tracker.isAttachedId(id)).toBe(expected);
    });

    it("returns nothing from getAttached for an entity that is not attached", () => {
        expect(rowTracker().getAttached(row("missing"))).toBeUndefined();
    });

    it("reports a clean attachment as not modified", () => {
        const tracker = rowTracker();
        const attached = proxied(tracker, row("a"));

        expect(tracker.getAttached(attached)).toEqual({ doc: attached, changeType: "notModified" });
    });

    it("reports a proxy-edited attachment as properties changed", () => {
        const tracker = rowTracker();
        const attached = proxied(tracker, row("a"));

        attached.text = "edited";

        expect(tracker.getAttached(attached)?.changeType).toBe("propertiesChanged");
    });

    it("reports a diff-edited attachment as properties changed", () => {
        const tracker = diffTracker();
        const attached = tracker.resolve(row("a"), null);

        attached.text = "edited";

        expect(tracker.getAttached(attached)?.changeType).toBe("propertiesChanged");
    });

    it("keeps the marked-dirty change type on getAttached", () => {
        const tracker = rowTracker();
        const attached = proxied(tracker, row("a"));

        tracker.markDirty([attached]);

        expect(tracker.getAttached(attached)?.changeType).toBe("markedDirty");
    });

    it("attaches an entity that arrives already edited as properties changed", () => {
        const tracker = rowTracker();
        const [tracked] = tracker.enrich([row("a")], "proxy");
        tracked.text = "edited";

        tracker.resolve(tracked, null);

        expect(tracker.getAttached(tracked)?.changeType).toBe("propertiesChanged");
    });
});

describe("ChangeTracker replaceAttachment", () => {
    it("swaps only the attachment holding the given instance", () => {
        const tracker = rowTracker();
        const first = tracker.resolve(row("a"), null);
        const second = tracker.resolve(row("b"), null);
        const replacement = row("b", "replaced");

        tracker.replaceAttachment(second, replacement);

        expect(tracker.filterAttached(() => true)).toEqual([first, replacement]);
        expect(tracker.findAttached(entity => entity.id === "b")).toBe(replacement);
    });
});

describe("ChangeTracker tags on resolve", () => {
    const tagValues = (tracker: ChangeTracker<RowRoot>) => [...tracker.tags.get().values()];

    it("tags a re-resolved entity when a tag is given", () => {
        const tracker = rowTracker();
        tracker.resolve(row("a"), null);

        tracker.resolve(row("a"), "requery");

        expect(tagValues(tracker)).toEqual(["requery"]);
    });

    it("records no tag for a re-resolve without one", () => {
        const tracker = rowTracker();
        tracker.resolve(row("a"), null);

        tracker.resolve(row("a"), null);

        expect(tagValues(tracker)).toEqual([]);
    });

    it("tags the caller's instance when an attach adopts it", () => {
        const tracker = rowTracker();
        tracker.resolve(row("a"), null);
        const adopted = row("a", "adopted");

        tracker.resolve(adopted, "adopt", { adopt: true });

        expect(tracker.tags.get().get(adopted)).toBe("adopt");
    });

    it("records no tag when an adopting attach has none", () => {
        const tracker = rowTracker();
        tracker.resolve(row("a"), null);

        tracker.resolve(row("a", "adopted"), null, { adopt: true });

        expect(tagValues(tracker)).toEqual([]);
    });

    it("tags a diff-dirty row that a merge leaves alone", () => {
        const tracker = diffTracker();
        const attached = tracker.resolve(row("a"), null);
        attached.text = "edited";

        tracker.resolve(row("a"), "merge", { merge: true });

        expect(tagValues(tracker)).toEqual(["merge"]);
    });

    it("records no tag for a diff-dirty row merged without one", () => {
        const tracker = diffTracker();
        const attached = tracker.resolve(row("a"), null);
        attached.text = "edited";

        tracker.resolve(row("a"), null, { merge: true });

        expect(tagValues(tracker)).toEqual([]);
    });

    it("keeps a diff edit when the same instance is adopted again", () => {
        const tracker = diffTracker();
        const attached = tracker.resolve(row("a"), null);
        attached.text = "edited";

        tracker.resolve(attached, null, { adopt: true });

        expect(tracker.hasChanges()).toBe(true);
    });
});

describe("ChangeTracker baselines outside diff mode", () => {
    it("reports the current content of an untracked attachment as removed", () => {
        const tracker = rowTracker();
        const attached = tracker.resolve(row("a", "before"), null);
        attached.text = "after";

        tracker.remove([attached], null, () => undefined);

        expect(tracker.prepareRemovals()).toEqual([row("a", "after")]);
    });

    it("reports the current content of an untracked attachment removed after a merge", () => {
        const tracker = rowTracker();
        const attached = tracker.resolve(row("a", "before"), null);
        tracker.resolve(row("a", "before"), null, { merge: true });
        attached.text = "after";

        tracker.remove([attached], null, () => undefined);

        expect(tracker.prepareRemovals()).toEqual([row("a", "after")]);
    });

    it("does not start hashing an untracked attachment after a merge", () => {
        const tracker = rowTracker();
        const attached = tracker.resolve(row("a", "before"), null);
        tracker.resolve(row("a", "before"), null, { merge: true });

        attached.text = "after";

        expect(tracker.hasChanges()).toBe(false);
    });
});

describe("ChangeTracker change types", () => {
    it("reports a marked-dirty row as marked dirty", () => {
        const tracker = rowTracker();
        const attached = tracker.resolve(row("a"), null);

        tracker.markDirty([attached]);

        expect(onlyChange(tracker)?.changeType).toBe("markedDirty");
    });

    it("reports a diff edit as properties changed", () => {
        const tracker = diffTracker();
        const attached = tracker.resolve(row("a"), null);

        attached.text = "edited";

        expect(onlyChange(tracker)?.changeType).toBe("propertiesChanged");
    });

    it("keeps marked dirty for a diff row that was also edited", () => {
        const tracker = diffTracker();
        const attached = tracker.resolve(row("a"), null);
        tracker.markDirty([attached]);

        attached.text = "edited";

        expect(onlyChange(tracker)?.changeType).toBe("markedDirty");
    });

    it("reports every root as previous for a reverted row marked dirty", () => {
        const tracker = rowTracker();
        const attached = proxied(tracker, row("a", "hello", 3));
        attached.text = "edited";
        attached.text = "hello";

        tracker.markDirty([attached]);

        expect(onlyChange(tracker)?.previous).toEqual({ id: "a", text: "hello", count: 3 });
    });
});

describe("ChangeTracker immutable updates beside proxy edits", () => {
    const editedBothWays = () => {
        const tracker = rowTracker();
        const first = proxied(tracker, row("a", "first"));
        const second = proxied(tracker, row("b", "second"));
        first.text = "first edited";
        second.text = "second edited";
        tracker.updateImmutable(first, { count: 9 });
        return tracker;
    };

    it("sends a row edited both ways once and keeps the other row", () => {
        const ids = editedBothWays().getAttachmentsChanges().map(change => change.entity.id);

        expect(ids).toEqual(["b", "a"]);
    });

    it("reports the immutable update as properties changed", () => {
        const changes = editedBothWays().getAttachmentsChanges();

        expect(changes.map(change => change.changeType)).toEqual(["propertiesChanged", "propertiesChanged"]);
    });
});

describe("ChangeTracker deltas by property name", () => {
    const renamedTracker = () => new ChangeTracker<RenamedRoot>(renamedSchema);

    it("names a renamed property's storage column in a proxy delta", () => {
        const tracker = renamedTracker();
        const [tracked] = tracker.enrich([{ id: "a", label: "before" }], "proxy");
        tracker.resolve(tracked, null);

        tracked.label = "after";

        expect(tracker.getAttachmentsChanges()[0]?.delta).toEqual({ wire_label: "after" });
    });

    it("resolves a patch keyed by storage name to its column", () => {
        const tracker = renamedTracker();
        const attached = tracker.resolve({ id: "a", label: "before" }, null);

        tracker.updateImmutable(attached, { wire_label: "after" });

        expect(Object.keys(tracker.getAttachmentsChanges()[0]?.delta ?? {})).toEqual(["wire_label"]);
    });
});

describe("ChangeTracker previous values for nested edits", () => {
    const nestedTracker = () => new ChangeTracker<NestedRoot>(nestedSchema);

    const nestedRow = (tracker: ChangeTracker<NestedRoot>) => {
        const [tracked] = tracker.enrich([{ id: "a", nested: { value: "before" } }], "proxy");
        return tracker.resolve(tracked, null);
    };

    it("restores the nested value an edit replaced", () => {
        const tracker = nestedTracker();
        const attached = nestedRow(tracker);

        if (attached.nested != null) {
            attached.nested.value = "after";
        }

        expect(tracker.getAttachmentsChanges()[0]?.previous).toEqual({ nested: { value: "before" } });
    });

    it("reports only root columns as previous for a nested row marked dirty", () => {
        const tracker = nestedTracker();
        const attached = nestedRow(tracker);

        tracker.markDirty([attached]);

        expect(Object.keys(tracker.getAttachmentsChanges()[0]?.previous ?? {})).toEqual(["id", "nested"]);
    });

    it("skips a nested original whose parent was cleared afterwards", () => {
        const tracker = nestedTracker();
        const attached = nestedRow(tracker);

        if (attached.nested != null) {
            attached.nested.value = "after";
        }
        attached.nested = null;

        expect(tracker.getAttachmentsChanges()[0]?.previous).toEqual({ nested: { value: "after" } });
    });

    it("skips a deep original whose middle parent was cleared afterwards", () => {
        const tracker = new ChangeTracker<DeepRoot>(deepSchema);
        const [tracked] = tracker.enrich([{ id: "a", a: { b: { c: { d: "before" } } } }], "proxy");
        const attached = tracker.resolve(tracked, null);

        if (attached.a.b != null) {
            attached.a.b.c.d = "after";
        }
        attached.a.b = null;

        expect(tracker.getAttachmentsChanges()).toHaveLength(1);
    });
});
