import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { Script } from "node:vm";
import { s } from "../schema";
import { evaluate } from "./evaluate";
import { parseFragment, toExpression } from "./parser";
import { Comparator, Expression, SerializedExpression } from "./types";
import { Entity, EntityValue, entityFor, isEntity } from "@routier/test-utils/arbitraries/entity";
import {
    FilterComparator,
    FilterField,
    FilterLiteral,
    FilterNode,
    compileFilter,
    filterTree,
    renderFilter,
} from "@routier/test-utils/arbitraries/filter";

const schema = s.define("expression_properties", {
    id: s.string().key(),
    name: s.string(),
    rank: s.number(),
    active: s.boolean(),
    nick: s.string().nullable(),
    tags: s.array(s.string()),
    nested: s.object({ label: s.string() }),
}).compile();

type Row = Entity;

type ComparatorShape = { readonly comparator: Comparator; readonly negated: boolean; readonly strict: boolean };

const SHAPES: Record<FilterComparator, ComparatorShape> = {
    "===": { comparator: "equals", negated: false, strict: true },
    "!==": { comparator: "equals", negated: true, strict: true },
    "==": { comparator: "equals", negated: false, strict: false },
    "!=": { comparator: "equals", negated: true, strict: false },
    ">": { comparator: "greater-than", negated: false, strict: false },
    ">=": { comparator: "greater-than-equals", negated: false, strict: false },
    "<": { comparator: "less-than", negated: false, strict: false },
    "<=": { comparator: "less-than-equals", negated: false, strict: false },
    "startsWith": { comparator: "starts-with", negated: false, strict: false },
    "endsWith": { comparator: "ends-with", negated: false, strict: false },
    "includes": { comparator: "includes", negated: false, strict: false },
};

const SWAPPED: Record<Comparator, Comparator> = {
    "equals": "equals",
    "starts-with": "starts-with",
    "ends-with": "ends-with",
    "includes": "includes",
    "greater-than": "less-than",
    "greater-than-equals": "less-than-equals",
    "less-than": "greater-than",
    "less-than-equals": "greater-than-equals",
};

const EQUALITY: FilterComparator[] = ["===", "!==", "==", "!="];
const RELATIONAL: FilterComparator[] = [...EQUALITY, ">", ">=", "<", "<="];
const TEXT: FilterComparator[] = [...RELATIONAL, "startsWith", "endsWith", "includes"];

const anyString = fc.oneof(fc.string(), fc.string({ unit: "binary" }));
const anyNumber = fc.oneof(fc.integer(), fc.double({ noNaN: true, noDefaultInfinity: true }));

type Pools = { readonly strings: fc.Arbitrary<FilterLiteral>; readonly numbers: fc.Arbitrary<FilterLiteral> };

const fieldsFrom = ({ strings, numbers }: Pools): FilterField[] => [
    { path: "name", comparators: TEXT, values: strings },
    { path: "nested.label", comparators: TEXT, values: strings },
    { path: "rank", comparators: RELATIONAL, values: numbers },
    { path: "active", comparators: EQUALITY, values: fc.boolean() },
    { path: "nick", comparators: EQUALITY, values: fc.option(strings, { nil: null }) },
];

const sameTypeFields = fieldsFrom({ strings: anyString, numbers: anyNumber });

const rowsArbitrary = fc.array(entityFor(schema), { minLength: 1, maxLength: 6 });

type Read = (row: Row) => EntityValue | undefined;

const valuesAt = (rows: readonly Row[], read: Read): FilterLiteral[] =>
    rows.map(read).filter((value): value is string | number => typeof value === "string" || typeof value === "number");

const nestedLabel: Read = row => {
    const nested = row.nested;

    return nested !== undefined && isEntity(nested) ? nested.label : undefined;
};

const poolsFrom = (rows: readonly Row[], mixed: boolean): Pools => {
    const seen = [...valuesAt(rows, row => row.name), ...valuesAt(rows, nestedLabel), ...valuesAt(rows, row => row.rank)];
    const literal = fc.oneof(fc.constantFrom(...seen), anyString, anyNumber, fc.boolean(), fc.constant(null));
    const strings = fc.oneof(fc.constantFrom(...valuesAt(rows, row => row.name)), anyString);
    const numbers = fc.oneof(fc.constantFrom(...valuesAt(rows, row => row.rank)), anyNumber);

    return mixed ? { strings: literal, numbers: literal } : { strings, numbers };
};

const expectedTree = (node: FilterNode): SerializedExpression => {
    if (node.kind === "branch") {
        return { type: "operator", operator: node.operator, left: expectedTree(node.left), right: expectedTree(node.right) };
    }

    const shape = SHAPES[node.comparator];

    return {
        type: "comparator",
        comparator: node.flipped ? SWAPPED[shape.comparator] : shape.comparator,
        negated: shape.negated !== node.negated,
        strict: shape.strict,
        left: { type: "property", path: node.path },
        right: { type: "value", value: node.value },
    };
};

const viaJson = (tree: SerializedExpression): SerializedExpression => JSON.parse(JSON.stringify(tree));

const parse = (body: string): Expression => toExpression(schema, compileFilter<Row>(body));

const outcome = (filter: (row: Row) => boolean, row: Row): boolean | "throws" => {
    try {
        return filter(row);
    } catch {
        return "throws";
    }
};

const disagreements = (body: string, rows: readonly Row[], mayAbstain: boolean): string[] => {
    const tree = parse(body);
    const filter = compileFilter<Row>(body);

    return rows.flatMap(row => {
        const expected = outcome(filter, row);
        const actual = evaluate(tree, row);
        const agrees = expected === "throws" || actual === expected || (mayAbstain && actual === undefined);

        return agrees ? [] : [`${JSON.stringify(row)} closure=${expected} tree=${actual}`];
    });
};

const rowsWithTree = (mixed: boolean) =>
    rowsArbitrary.chain(rows => fc.tuple(fc.constant(rows), filterTree(fieldsFrom(poolsFrom(rows, mixed)))));

const TOKENS = [
    "r.name", "r.rank", "r.active", "r.nick", "r.tags", "r.nested.label", "r.missing", "r.name.length", "r.tags.length",
    "\"a\"", "\"\"", "\"5\"", "\"true\"", "0", "1", "5", "-1", "1.5", "true", "false", "null", "undefined", "NaN",
    "===", "!==", "==", "!=", ">", ">=", "<", "<=", "&&", "||", "!", "??", "?", ":", "+", "-", "*", "%",
    ".startsWith(\"a\")", ".includes(\"a\")", ".toLowerCase()", ".toUpperCase()", ".trim()", "(", ")",
];

const isExpressionSource = (body: string): boolean => {
    try {
        return new Script(`((r) => (${body}))`) instanceof Script;
    } catch {
        return false;
    }
};

const tokenSoup = fc.array(fc.constantFrom(...TOKENS), { minLength: 1, maxLength: 8 })
    .map(tokens => tokens.join(" "))
    .filter(isExpressionSource);

describe("expression parser properties", () => {
    it("parses a rendered filter tree back to the same tree", () => {
        fc.assert(fc.property(filterTree(sameTypeFields), node => {
            const parsed = Expression.toJson(parse(renderFilter(node, "r")));

            expect(viaJson(parsed)).toEqual(viaJson(expectedTree(node)));
        }));
    });

    it("rebuilds the same tree after the tree crosses a JSON wire", () => {
        fc.assert(fc.property(filterTree(sameTypeFields), node => {
            const parsed = Expression.toJson(parse(renderFilter(node, "r")));
            const rebuilt = Expression.toJson(Expression.fromJson(viaJson(parsed), schema));

            expect(viaJson(rebuilt)).toEqual(viaJson(parsed));
        }));
    });

    it("evaluates a parsed same-type filter like the closure it came from", () => {
        fc.assert(fc.property(rowsWithTree(false), ([rows, node]) => {
            expect(disagreements(renderFilter(node, "r"), rows, false)).toEqual([]);
        }));
    });

    it("never parses a mixed-type filter into a tree that disagrees with the closure", () => {
        fc.assert(fc.property(rowsWithTree(true), ([rows, node]) => {
            expect(disagreements(renderFilter(node, "r"), rows, true)).toEqual([]);
        }));
    });

    it("never parses token soup into a tree that disagrees with the closure", () => {
        fc.assert(fc.property(rowsArbitrary, tokenSoup, (rows, body) => {
            expect(disagreements(body, rows, true)).toEqual([]);
        }));
    });

    it("rebuilds any parsed token soup tree after it crosses a JSON wire, with the same answers", () => {
        fc.assert(fc.property(rowsArbitrary, tokenSoup, (rows, body) => {
            const tree = parse(body);
            const rebuilt = Expression.fromJson(viaJson(Expression.toJson(tree)), schema);

            expect(rows.map(row => evaluate(rebuilt, row))).toEqual(rows.map(row => evaluate(tree, row)));
            expect(viaJson(Expression.toJson(rebuilt))).toEqual(viaJson(Expression.toJson(tree)));
        }));
    });

    it("returns a tree or NOT_PARSABLE for any fragment text, and never throws", () => {
        fc.assert(fc.property(fc.oneof(fc.string(), fc.string({ unit: "binary" })), text => {
            expect(parseFragment(schema, text, "r")).toBeInstanceOf(Expression);
        }));
    });
});
