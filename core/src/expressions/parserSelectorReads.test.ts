import { describe, expect, it } from "@jest/globals";
import { parseSelector } from "./parser";
import { SelectedSummary, fromSource, probeSchema, selectionOf, variableRefusal } from "./parser.test.helpers";

const refusal = (reason: string): SelectedSummary => ({ kind: "not-parsable", reason: `Unsupported expression format: ${reason}` });

const computed = (reads: string[]): SelectedSummary =>
    ({ kind: "value", property: reads.length === 1 ? reads[0] : null, reads, isDirectProperty: false });

describe("a value selector", () => {
    it.each<[string, string, SelectedSummary]>([
        ["a bracketed property", "r => (r.price)", { kind: "value", property: "price", reads: ["price"], isDirectProperty: true }],
        ["a member after a transform", "r => r.name.toLowerCase().foo", computed(["name"])],
        ["a member of a bracketed property", "r => (r.name).foo", computed(["name"])],
        ["a call on a bracketed property", "r => (r.name).foo(r.price)", computed(["name", "price"])],
        ["a call with two arguments", "r => r.name.padStart(3, r.price)", computed(["name", "price"])],
        ["a comparator method", "r => r.name.startsWith(r.other)", computed(["name", "other"])],
    ])("reads %s", (_, source, expected) => {
        expect(selectionOf(source)).toEqual(expected);
    });

    it.each([
        ["a block that declares", "r => { const x = 1; return r.name }", "a selector block that does more than return"],
        ["a block starting with a string", 'r => { "return" r.name }', "a selector block that does more than return"],
        ["a block starting with another name", "r => { foo r.name }", "a selector block that does more than return"],
        ["a token after the value", "r => r.price r.name", "unexpected token 'r'"],
        ["arguments with no comma", "r => r.name.padStart(3 r.price)", "expected ')'"],
        ["an unknown call inside .includes()", "r => [1].includes(r.when.getFullYear())", "arithmetic inside .includes()"],
        ["an unknown call inside .startsWith()", "r => r.name.startsWith(r.when.getFullYear())", "arithmetic inside .startsWith()"],
        ["an unknown call compared on the left", "r => r.when.getFullYear() > 2000 ? 1 : 2", "a call with no expression form inside a comparison"],
        ["an unknown call compared on the right", "r => 2000 < r.when.getFullYear() ? 1 : 2", "a call with no expression form inside a comparison"],
        ["an unknown call with literal arguments inside arithmetic", 'r => r.name.padStart(3, "x") + 1 > 5 ? 1 : 2', "a call with no expression form inside arithmetic"],
    ])("refuses %s", (_, source, reason) => {
        expect(selectionOf(source)).toEqual(refusal(reason));
    });
});

describe("an object selector", () => {
    it.each<[string, string, SelectedSummary]>([
        ["no fields", "r => ({})", { kind: "object", fields: [] }],
        ["a string key", 'r => ({ "a": r.price })', { kind: "object", fields: [{ name: "a", property: "price", reads: ["price"], isDirectProperty: true }] }],
    ])("reads %s", (_, source, expected) => {
        expect(selectionOf(source)).toEqual(expected);
    });

    it.each([
        ["a number key", "r => ({ 5: r.price })", "the object key '5'"],
        ["fields with no comma", "r => ({ a: r.price b: r.name })", "expected '}'"],
    ])("refuses %s", (_, source, reason) => {
        expect(selectionOf(source)).toEqual(refusal(reason));
    });

    it.each([
        ["a string", 'r => ({ "r" })', "r"],
        ["an unbound name", "r => ({ x })", "x"],
    ])("refuses shorthand for %s", (_, source, name) => {
        expect(selectionOf(source)).toEqual({ kind: "not-parsable", reason: variableRefusal(name) });
    });
});

it("keeps an earlier selector cached after reading another", () => {
    const first = fromSource("r => r.other");
    const earlier = parseSelector(probeSchema, first);

    parseSelector(probeSchema, fromSource("r => r.id"));

    expect(parseSelector(probeSchema, first)).toBe(earlier);
});
