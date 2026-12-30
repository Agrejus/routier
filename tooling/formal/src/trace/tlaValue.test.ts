import { describe, expect, it } from "@jest/globals";
import { renderTla, tla, tlaModule } from "./tlaValue";

describe("renderTla", () => {
    it.each([
        ["a plain string", tla.str("add"), '"add"'],
        ["a string with quotes, backslashes and a newline", tla.str('a"b\\c\nd'), '"a\\"b\\\\c\\nd"'],
        ["a positive integer", tla.int(7), "7"],
        ["zero", tla.int(0), "0"],
        ["a negative integer in parentheses", tla.int(-1), "(-1)"],
        ["true", tla.bool(true), "TRUE"],
        ["false", tla.bool(false), "FALSE"],
        ["an empty sequence", tla.seq([]), "<<>>"],
        ["a sequence in order", tla.seq([tla.int(2), tla.int(1)]), "<<2, 1>>"],
        ["an empty set", tla.set([]), "{}"],
        ["a set sorted without duplicates", tla.set([tla.str("b"), tla.str("a"), tla.str("b")]), '{"a", "b"}'],
        ["a record", tla.record({ ent: tla.str("e1"), seq: tla.int(3) }), '[ent |-> "e1", seq |-> 3]'],
        ["nested values", tla.seq([tla.record({ rows: tla.set([tla.bool(true)]) })]), "<<[rows |-> {TRUE}]>>"],
    ])("renders %s", (_label, value, expected) => {
        expect(renderTla(value)).toBe(expected);
    });
});

describe("tla", () => {
    it.each([1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])("refuses %p as an integer", value => {
        expect(() => tla.int(value)).toThrow("not a TLA+ integer");
    });

    it("refuses a record without fields", () => {
        expect(() => tla.record({})).toThrow("at least one field");
    });

    it.each(["1st", "with space", "dash-ed", ""])("refuses %p as a field name", name => {
        expect(() => tla.record({ [name]: tla.int(1) })).toThrow("not a TLA+ identifier");
    });
});

describe("tlaModule", () => {
    it("writes the header, the imports and one definition per line", () => {
        expect(tlaModule("Data", ["Integers", "Sequences"], { Traces: tla.seq([]), Limit: tla.int(-2) })).toBe(
            "---- MODULE Data ----\nEXTENDS Integers, Sequences\nTraces == <<>>\nLimit == (-2)\n====\n",
        );
    });

    it("leaves out EXTENDS when nothing is imported", () => {
        expect(tlaModule("Data", [], { Flag: tla.bool(true) })).toBe("---- MODULE Data ----\nFlag == TRUE\n====\n");
    });

    it.each([
        ["module", () => tlaModule("Bad Name", [], { Flag: tla.bool(true) })],
        ["import", () => tlaModule("Data", ["Not-A-Module"], { Flag: tla.bool(true) })],
        ["definition", () => tlaModule("Data", [], { "bad name": tla.bool(true) })],
    ])("refuses a %s name that is not an identifier", (_label, render) => {
        expect(render).toThrow("not a TLA+ identifier");
    });
});
