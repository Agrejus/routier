import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { Expression } from "../../expressions";
import { s } from "../../schema";
import { UnknownRecord } from "../../utilities";
import { applyInnerOptions, distinctJoinKeys, executeJoin, hashJoin, JoinKeyReference, JoinKind, JoinTuple, semiJoinFilter } from "./join";
import { QueryOptionsCollection } from "./QueryOptionsCollection";

type Key = string | number | null | undefined;
type OuterRow = { id: number; key: Key; link: { id: Key } | null };
type InnerRow = { id: number; ref: Key; meta: { ref: Key } | null; tag: string };

const outerSchema = s.define("join_property_outer", { id: s.number().key(), key: s.string() }).compile();

const OUTER_KEYS: readonly { reference: JoinKeyReference; read: (row: OuterRow) => Key }[] = [
    { reference: { propertyName: "key", property: null }, read: row => row.key },
    { reference: { propertyName: "link.id", property: null }, read: row => row.link?.id },
    { reference: { propertyName: "key", property: outerSchema.getProperty("key") }, read: row => row.key },
];

const INNER_KEYS: readonly { reference: JoinKeyReference; read: (row: InnerRow) => Key }[] = [
    { reference: { propertyName: "ref", property: null }, read: row => row.ref },
    { reference: { propertyName: "meta.ref", property: null }, read: row => row.meta?.ref },
];

const keyArbitrary: fc.Arbitrary<Key> = fc.constantFrom<Key>(null, undefined, Number.NaN, 0, -0, 1, 2, "1", "a", "b");

const outerRowsArbitrary = fc.array(fc.record({ key: keyArbitrary, link: fc.option(fc.record({ id: keyArbitrary }), { nil: null }) }), { maxLength: 8 })
    .map(rows => rows.map((row, index): OuterRow => ({ id: index, ...row })));

const innerRowsArbitrary = fc.array(fc.record({
    ref: keyArbitrary,
    meta: fc.option(fc.record({ ref: keyArbitrary }), { nil: null }),
    tag: fc.constantFrom("kept", "scoped-out"),
}), { maxLength: 8 }).map(rows => rows.map((row, index): InnerRow => ({ id: 100 + index, ...row })));

const kindArbitrary = fc.constantFrom<JoinKind>("inner", "left");

const nestedLoopJoin = <TOuter, TInner>(
    kind: JoinKind,
    outerRows: readonly TOuter[],
    innerRows: readonly TInner[],
    readOuter: (row: TOuter) => Key,
    readInner: (row: TInner) => Key,
): [TOuter, TInner | undefined][] => outerRows.flatMap((outer): [TOuter, TInner | undefined][] => {
    const key = readOuter(outer);
    const matches = innerRows.filter(inner => key != null && key === readInner(inner));

    if (matches.length === 0) {
        return kind === "left" ? [[outer, undefined]] : [];
    }

    return matches.map((inner): [TOuter, TInner] => [outer, inner]);
});

const scopeOptions = () => {
    const options = new QueryOptionsCollection<InnerRow>();

    options.add("filter", { filter: (row: InnerRow) => row.tag === "kept", expression: Expression.NOT_PARSABLE });

    return options;
};

const joinShape = fc.record({
    kind: kindArbitrary,
    outerRows: outerRowsArbitrary,
    innerRows: innerRowsArbitrary,
    outerKey: fc.constantFrom(...OUTER_KEYS),
    innerKey: fc.constantFrom(...INNER_KEYS),
});

describe("hash join against a nested-loop join", () => {
    it("pairs exactly the rows a nested loop pairs, in outer then inner order", () => {
        fc.assert(fc.property(joinShape, ({ kind, outerRows, innerRows, outerKey, innerKey }) => {
            const actual: JoinTuple[] = hashJoin({ kind, outerRows, innerRows, outerKey: outerKey.reference, innerKey: innerKey.reference });

            expect(actual).toEqual(nestedLoopJoin(kind, outerRows, innerRows, outerKey.read, innerKey.read));
        }));
    });

    it("pairs only the inner rows that pass the inner side's own filters", () => {
        fc.assert(fc.property(joinShape, ({ kind, outerRows, innerRows, outerKey, innerKey }) => {
            const actual = executeJoin({
                option: {
                    kind,
                    innerSchemaId: outerSchema.id,
                    outerKey: outerKey.reference,
                    innerKey: innerKey.reference,
                    innerOptions: scopeOptions(),
                    crossPlugin: false,
                    semiJoinKeyThreshold: 500,
                },
                outerRows,
                innerRows,
            });
            const scoped = innerRows.filter(row => row.tag === "kept");

            expect(actual).toEqual(nestedLoopJoin(kind, outerRows, scoped, outerKey.read, innerKey.read));
        }));
    });

    it("pairs the same rows when the inner side is prefiltered to the outer side's keys", () => {
        fc.assert(fc.property(joinShape, ({ kind, outerRows, innerRows, outerKey, innerKey }) => {
            const keys = distinctJoinKeys(outerRows, outerKey.reference) ?? new Set<Key>();
            const options = new QueryOptionsCollection<InnerRow>();

            options.add("filter", semiJoinFilter(innerKey.reference, keys));

            const prefiltered = applyInnerOptions(innerRows, options);
            const join = (inner: UnknownRecord[]) => hashJoin({ kind, outerRows, innerRows: inner, outerKey: outerKey.reference, innerKey: innerKey.reference });

            expect(join(prefiltered)).toEqual(join(innerRows));
        }));
    });
});

describe("distinctJoinKeys", () => {
    it("returns the distinct matchable keys, or null once there are more than the threshold", () => {
        fc.assert(fc.property(outerRowsArbitrary, fc.constantFrom(...OUTER_KEYS), fc.nat({ max: 6 }), (rows, key, threshold) => {
            const expected = new Set(rows.map(key.read).filter(value => value != null && Number.isNaN(value) === false));

            expect(distinctJoinKeys(rows, key.reference, threshold)).toEqual(expected.size > threshold ? null : expected);
        }));
    });
});
