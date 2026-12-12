import { describe, expect, it } from "@jest/globals";
import { s } from "../schema";
import { evaluate } from "./evaluate";
import { toExpression } from "./parser";
import { Expression } from "./types";
import { compileFilter } from "@routier/test-utils/arbitraries/filter";

const schema = s.define("loose_coercion", {
    id: s.string().key(),
    name: s.string(),
    rank: s.number(),
    active: s.boolean(),
}).compile();

type Row = { readonly id: string; readonly name: string; readonly rank: number; readonly active: boolean };

const row: Row = { id: "a", name: "05", rank: 5, active: true };

const parse = (body: string): Expression => toExpression(schema, compileFilter<Row>(body));

describe("loose comparisons whose literal JavaScript would coerce the other way", () => {
    it.each([
        ["a number against a string property", "r.name == 5"],
        ["a boolean against a string property", "r.name >= false"],
        ["a string against a boolean property", "r.active == \"true\""],
        ["a number against a boolean property", "r.active == 2"],
    ])("refuses %s rather than comparing it the wrong way", (_label, body) => {
        expect(Expression.isNotParsable(parse(body))).toBe(true);
    });

    it("refuses a bound param whose type JavaScript would coerce the other way", () => {
        expect(Expression.isNotParsable(toExpression(schema, ([r, p]: [Row, { value: string | number }]) => r.name == p.value, { value: 5 }))).toBe(true);
    });

    it.each([
        ["a string against a number property", "r.rank == \"5\"", true],
        ["a boolean against a number property", "r.rank > true", true],
        ["a string against a string property", "r.name == \"05\"", true],
        ["null against a string property", "r.name == null", false],
    ])("still coerces %s, where the conversion matches JavaScript", (_label, body, expected) => {
        const tree = parse(body);

        expect([Expression.isNotParsable(tree), evaluate(tree, row)]).toEqual([false, expected]);
    });
});

describe("a property standing alone as a condition", () => {
    it.each([
        ["a string property", "r.name"],
        ["a number property", "r.rank"],
    ])("refuses %s, which JavaScript reads as truthiness", (_label, body) => {
        expect(Expression.isNotParsable(parse(body))).toBe(true);
    });

    it("compares a boolean property with true", () => {
        expect(evaluate(parse("r.active"), row)).toBe(true);
    });
});
