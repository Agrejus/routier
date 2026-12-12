import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { FilterField, FilterNode, compileFilter, filterSource, filterTree, renderFilter } from "./filter";

type Row = { readonly price: number; readonly name: string };

const FIELDS: FilterField[] = [
    { path: "price", comparators: [">", "<=", "==="], values: fc.integer({ min: -3, max: 3 }) },
    { path: "name", comparators: ["startsWith", "endsWith", "includes", "!=="], values: fc.constantFrom("a", "b\"c") },
];

const leaves = (node: FilterNode): FilterNode[] =>
    node.kind === "branch" ? [...leaves(node.left), ...leaves(node.right)] : [node];

describe("renderFilter", () => {
    it.each<[string, FilterNode, string]>([
        ["a plain comparison", { kind: "leaf", path: "price", comparator: ">", value: 2, negated: false, flipped: false }, "r.price > 2"],
        ["a flipped comparison", { kind: "leaf", path: "price", comparator: "<=", value: -1, negated: false, flipped: true }, "-1 <= r.price"],
        ["a negated comparison", { kind: "leaf", path: "price", comparator: "===", value: null, negated: true, flipped: false }, "!(r.price === null)"],
        ["negative zero", { kind: "leaf", path: "price", comparator: "===", value: -0, negated: false, flipped: false }, "r.price === -0"],
        ["a quoted string", { kind: "leaf", path: "name", comparator: "!==", value: "b\"c", negated: false, flipped: false }, "r.name !== \"b\\\"c\""],
        ["a method", { kind: "leaf", path: "name", comparator: "startsWith", value: "a", negated: false, flipped: false }, "r.name.startsWith(\"a\")"],
        ["a boolean literal", { kind: "leaf", path: "price", comparator: "==", value: true, negated: false, flipped: false }, "r.price == true"],
    ])("renders %s", (_label, node, expected) => {
        expect(renderFilter(node, "r")).toBe(expected);
    });

    it("renders a branch with both sides bracketed", () => {
        const left: FilterNode = { kind: "leaf", path: "price", comparator: ">", value: 1, negated: false, flipped: false };
        const right: FilterNode = { kind: "leaf", path: "name", comparator: "includes", value: "a", negated: false, flipped: false };

        expect(renderFilter({ kind: "branch", operator: "||", left, right }, "x")).toBe("(x.price > 1) || (x.name.includes(\"a\"))");
    });
});

describe("filterTree", () => {
    it("never flips a method comparison", () => {
        fc.assert(fc.property(filterTree(FIELDS), node => {
            expect(leaves(node).filter(leaf => leaf.kind === "leaf" && leaf.flipped && ["startsWith", "endsWith", "includes"].includes(leaf.comparator))).toEqual([]);
        }));
    });

    it("draws every leaf from the comparators and values of its own field", () => {
        fc.assert(fc.property(filterTree(FIELDS), node => {
            const stray = leaves(node).filter(leaf => leaf.kind === "leaf" && FIELDS.find(field => field.path === leaf.path)?.comparators.includes(leaf.comparator) !== true);

            expect(stray).toEqual([]);
        }));
    });

    it("produces both branches and leaves", () => {
        const kinds = new Set(fc.sample(filterTree(FIELDS), { numRuns: 200, seed: 7 }).map(node => node.kind));

        expect([...kinds].sort()).toEqual(["branch", "leaf"]);
    });
});

describe("filterSource", () => {
    it("renders bodies that compile into filters", () => {
        fc.assert(fc.property(filterSource(FIELDS), body => {
            expect(typeof compileFilter<Row>(body)({ price: 1, name: "ab" })).toBe("boolean");
        }));
    });
});

describe("compileFilter", () => {
    it("runs the body against the row it is given", () => {
        const filter = compileFilter<Row>("r.price > 1 && r.name.startsWith(\"a\")");

        expect([filter({ price: 2, name: "ab" }), filter({ price: 0, name: "ab" }), filter({ price: 2, name: "b" })]).toEqual([true, false, false]);
    });

    it("answers with the truthiness of the body", () => {
        expect([compileFilter<Row>("r.name")({ price: 0, name: "x" }), compileFilter<Row>("r.price")({ price: 0, name: "x" })]).toEqual([true, false]);
    });

    it("prints as the arrow function a parser reads", () => {
        expect(String(compileFilter<Row>("r.price > 1"))).toBe("(r) => r.price > 1");
    });

    it("lets an error in the body reach the caller", () => {
        expect(() => compileFilter<Row>("r.missing.value")({ price: 1, name: "a" })).toThrow();
    });
});
