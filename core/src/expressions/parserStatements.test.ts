import { describe, expect, it } from "@jest/globals";
import { SerializedExpression } from "./types";
import { both, compare, either, isTrue, property, refused, refusedWith, strictEquals, treeOf, value, variableRefusal } from "./parser.test.helpers";

const isFalse = compare("equals", property("active"), value(true), { strict: true, negated: true });
const above = (limit: number) => compare("greater-than", property("price"), value(limit));
const priceIs = (price: number) => strictEquals("price", price);
const priceIsNot = (price: number) => compare("equals", property("price"), value(price), { strict: true, negated: true });

describe("a block body", () => {
    it.each([
        ["a token after the block", "r => { return r.active } r.price", "unexpected token 'r'"],
        ["a lone return false", "r => { return false }", "a predicate no row can satisfy"],
        ["a return false closed by a semicolon", "r => { return false; }", "a predicate no row can satisfy"],
        ["a return false followed by more condition", "r => { return false || r.active }", "a filter condition must reference a schema property"],
        ["a return false followed by a string", 'r => { return false "}" }', "a filter condition must reference a schema property"],
        ["the string false returned", 'r => { return "false" }', "a filter condition must reference a schema property"],
        ["a return with nothing after it", "r => { return", "unexpected end of expression"],
        ["a statement that is a string", 'r => { "}" }', "a statement starting '}'"],
        ["a statement that is a number", "r => { 5 }", "a statement starting '5'"],
        ["an unknown statement", "r => { foo r.active }", "the statement 'foo'"],
        ["an if with no other branch at the end", "r => { if (r.active) return r.price > 1", "a block body that returns nothing"],
        ["an if whose branches both return false", "r => { if (r.active) return false; return false }", "a predicate no row can satisfy"],
    ])("refuses %s", (_, source, reason) => {
        expect(treeOf(source)).toEqual(refused(reason));
    });

    it("refuses returning an unbound name", () => {
        expect(treeOf("r => { return x }")).toEqual(refusedWith(variableRefusal("x")));
    });
});

describe("an if statement", () => {
    it.each<[string, string, SerializedExpression]>([
        ["returning false otherwise", "r => { if (r.active) return r.price > 1; return false }", both(isTrue("active"), above(1))],
        ["returning true when it holds", "r => { if (r.active) return true; return r.price > 1 }", either(isTrue("active"), above(1))],
        ["returning true otherwise", "r => { if (r.active) return r.price > 1; return true }", either(isFalse, above(1))],
        ["returning true when it holds and false otherwise", "r => { if (r.active) return true; return false }", isTrue("active")],
        ["returning true either way","r => { if (r.active) return true; return true }", { type: "empty" }],
        ["on a constant true condition", "r => { if (true) return r.active; return false }", isTrue("active")],
        [
            "returning a condition each way",
            "r => { if (r.active) return r.price > 1; return r.price < 0 }",
            either(both(isTrue("active"), above(1)), both(isFalse, compare("less-than", property("price"), value(0))))
        ],
    ])("is read %s", (_, source, expected) => {
        expect(treeOf(source)).toEqual(expected);
    });
});

describe("a switch statement", () => {
    it.each([
        ["a label that is no case", "r => { switch (r.price) { foo: return r.active } }", "'foo' inside a switch"],
        ["a label that is a string", 'r => { switch (r.price) { "case" 1: return r.active } }', "'case' inside a switch"],
        ["a case cut off after its colon", "r => { switch (r.price) { case 1:", "a block body that returns nothing"],
        ["a case cut off after its return", "r => { switch (r.price) { case 1: return r.active", "unexpected end of expression"],
        ["statements after a default", "r => { switch (r.price) { default: return r.active } return r.price > 1 }", "expected '}'"],
        ["a break followed by more statements", "r => { switch (r.price) { case 1: break } return r.active }", "a switch that breaks and then falls into more statements"],
    ])("refuses %s", (_, source, reason) => {
        expect(treeOf(source)).toEqual(refused(reason));
    });

    it.each<[string, string, SerializedExpression]>([
        ["a case falling into the default", "r => { switch (r.price) { case 1: default: return r.active } }", both(priceIsNot(1), isTrue("active"))],
        ["only a default", "r => { switch (r.price) { default: return r.active } }", isTrue("active")],
        [
            "two cases",
            "r => { switch (r.price) { case 1: return r.active; case 2: return r.price > 3 } }",
            either(both(priceIs(1), isTrue("active")), both(priceIs(2), above(3)))
        ],
        [
            "a case that returns true",
            "r => { switch (r.price) { case 1: return r.active; case 2: return true } }",
            either(both(priceIs(1), isTrue("active")), priceIs(2))
        ],
        [
            "a break after a return",
            "r => { switch (r.price) { case 1: return r.active; break; case 2: return r.price > 3 } }",
            either(both(priceIs(1), isTrue("active")), both(priceIs(2), above(3)))
        ],
        [
            "two cases and a default",
            "r => { switch (r.price) { case 1: return r.active; case 2: return r.active; default: return r.price > 5 } }",
            either(
                either(both(priceIs(1), isTrue("active")), both(priceIs(2), isTrue("active"))),
                both(both(priceIsNot(1), priceIsNot(2)), above(5))
            )
        ],
    ])("is read with %s", (_, source, expected) => {
        expect(treeOf(source)).toEqual(expected);
    });
});
