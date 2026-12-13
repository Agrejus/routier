import { describe, expect, it } from "@jest/globals";
import { SerializedExpression } from "./types";
import { call, compare, isTrue, property, refused, strictEquals, treeOf, value, both } from "./parser.test.helpers";

const regex = (source: string) => value({ regex: { source, flags: "" } });
const bigint = (digits: string) => value({ bigint: digits });
const divideTwice = (first: SerializedExpression) => call("divide", call("divide", first, [value(2)]), [value(1)]);
const matches = (pattern: string) => compare("equals", call("matches", property("name"), [regex(pattern)]), value(true));

describe("a slash after a value divides", () => {
    it.each<[string, string, SerializedExpression]>([
        ["a number", "r => r.price === 10 / 2 / 1", strictEquals("price", 5)],
        ["a closing bracket", "r => r.price === (10) / 2 / 1", strictEquals("price", 5)],
        ["a bracketed divisor", "r => r.price === 10 / (2) / 1", strictEquals("price", 5)],
        ["a closing square bracket", 'r => r["price"] / 2 / 1 === 5', compare("equals", divideTwice(property("price")), value(5), { strict: true })],
        ["a string", 'r => r.name === "a" / 2 / 1', compare("equals", property("name"), divideTwice(value("a")), { strict: true })],
        ["a bigint", "r => r.price === 10n / 2n / 1n", compare("equals", property("price"), call("divide", call("divide", bigint("10"), [bigint("2")]), [bigint("1")]), { strict: true })],
        ["a regex", "r => r.active === /a/ / 2 / 1", compare("equals", property("active"), divideTwice(regex("a")), { strict: true })],
    ])("after %s", (_, source, expected) => {
        expect(treeOf(source)).toEqual(expected);
    });
});

describe("a slash where no value precedes it opens a regex", () => {
    it.each<[string, string, SerializedExpression]>([
        ["after an operator", "r => r.active && /a/.test(r.name)", both(isTrue("active"), matches("a"))],
        ["holding an escaped slash", "r => /a\\/b/.test(r.name)", matches("a\\/b")],
        ["holding a slash inside a class", "r => /[/]a/.test(r.name)", matches("[/]a")],
    ])("%s", (_, source, expected) => {
        expect(treeOf(source)).toEqual(expected);
    });

    it.each([
        ["broken by a newline", "r => /a\nb/.test(r.name)"],
        ["running to the end of the source", "r => r.name.match(/abc"],
    ])("is refused when %s", (_, source) => {
        expect(treeOf(source)).toEqual(refused("unterminated regular expression"));
    });
});

describe("comments", () => {
    it("ends a block comment that opens right after a star", () => {
        expect(treeOf("r => r.price */* note */ 2 === 10"))
            .toEqual(compare("equals", call("multiply", property("price"), [value(2)]), value(10), { strict: true }));
    });

    it("ends a line comment at the end of the source", () => {
        expect(treeOf("r => r.price === 5 // trailing")).toEqual(strictEquals("price", 5));
    });
});

describe("template interpolation holding quoted text", () => {
    it.each([
        ["a double-quoted brace", 'r => r.name === `a${"}"}b`', "a}b"],
        ["a single-quoted brace", "r => r.name === `a${'}'}b`", "a}b"],
        ["a template-quoted brace", "r => r.name === `a${`}`}b`", "a}b"],
        ["an escaped quote before a brace", 'r => r.name === `a${"\\"}"}b`', 'a"}b'],
        ["a nested interpolation", 'r => r.name === `a${`b${"c"}`}`', "abc"],
        ["an escaped quote after other text", 'r => r.name === `${"a\\"}"}`', 'a"}'],
    ])("reads %s", (_, source, expected) => {
        expect(treeOf(source)).toEqual(strictEquals("name", expected));
    });

    it("counts braces outside quotes", () => {
        expect(treeOf("r => r.name === `${/a{2}/.test(r.other)}`")).toEqual(compare(
            "equals",
            property("name"),
            call("to-string", call("matches", property("other"), [regex("a{2}")])),
            { strict: true }
        ));
    });

    it("refuses a quoted string that never closes", () => {
        expect(treeOf('r => r.name === `${"abc')).toEqual(refused("unterminated template interpolation"));
    });
});

describe("code escapes", () => {
    it.each([
        ["a braced \\x escape", 'r => r.name === "\\x{41}"', "'\\x' escape"],
        ["an unterminated braced \\u escape", 'r => r.name === "\\u{41"', "unterminated unicode escape"],
        ["a \\u escape cut short by the end of the source", 'r => r.name === "\\u41', "'\\u' escape"],
    ])("refuses %s", (_, source, reason) => {
        expect(treeOf(source)).toEqual(refused(reason));
    });
});

it("strips separators from a bigint", () => {
    expect(treeOf("r => r.price === 1_000n")).toEqual(compare("equals", property("price"), bigint("1000"), { strict: true }));
});

describe("a declaration's value runs to its own semicolon", () => {
    it.each([
        ["a bracketed value", "r => { const v = (1); return r.price === 1 }"],
        ["an array", "r => { const v = [1]; return r.price === 1 }"],
        ["an object", "r => { const v = {a: 1}; return r.price === 1 }"],
        ["a semicolon inside brackets", "r => { const v = (a; b); return r.price === 1 }"],
        ["a string holding a closing bracket", 'r => { const v = ")"; return r.price === 1 }'],
        ["a string holding an opening bracket", 'r => { const v = "("; return r.price === 1 }'],
    ])("past %s", (_, source) => {
        expect(treeOf(source)).toEqual(strictEquals("price", 1));
    });

    it.each([
        ["no value", "r => { const v = ; return r.price === 1 }", "a declaration with no value"],
        ["an unmatched closing bracket", "r => { const p = r.price) return r.price > 1 }", "a statement starting ')'"],
        ["a string where the name goes", 'r => { const "a" = 1; return r.price === 1 }', "the declaration 'a'"],
    ])("is refused with %s", (_, source, reason) => {
        expect(treeOf(source)).toEqual(refused(reason));
    });
});

describe("a bracketed group is told apart by real punctuation only", () => {
    it.each([
        ["an opening bracket", "("],
        ["a closing bracket", ")"],
    ])("reads a group holding a string of %s as a value", (_, text) => {
        expect(treeOf(`r => (r.name + "${text}") === "a${text}"`))
            .toEqual(compare("equals", call("add", property("name"), [value(text)]), value(`a${text}`), { strict: true }));
    });

    it("reads a group followed by optional chaining as a value", () => {
        expect(treeOf("r => (r.name)?.length > 1")).toEqual(compare("greater-than", call("length", property("name")), value(1)));
    });

    it("reads a string holding a question mark as no conditional", () => {
        expect(treeOf('r => r.name === ("?" + r.name)'))
            .toEqual(compare("equals", property("name"), call("add", value("?"), [property("name")]), { strict: true }));
    });

    it("refuses a group that never closes", () => {
        expect(treeOf("r => r.price === (r.price")).toEqual(refused("expected ')'"));
    });
});

describe("a bracketed conditional", () => {
    const conditional = (condition: SerializedExpression) =>
        call("conditional", condition, [value("a"), value("b")]);

    it.each<[string, string, SerializedExpression]>([
        ["a bracketed condition", 'r => r.name === ((r.active) ? "a" : "b")', isTrue("active")],
        ["a bracket inside the condition", 'r => r.name === (r.price > (1) ? "a" : "b")', compare("greater-than", property("price"), value(1))],
    ])("is read with %s", (_, source, condition) => {
        expect(treeOf(source)).toEqual(compare("equals", property("name"), conditional(condition), { strict: true }));
    });

    const plusConditional = compare(
        "equals",
        property("price"),
        call("add", property("price"), [call("conditional", isTrue("active"), [value(1), value(2)])]),
        { strict: true }
    );

    it("is read after a closed group that holds none", () => {
        expect(treeOf("r => r.price === (r.price) + (r.active ? 1 : 2)")).toEqual(plusConditional);
    });

    it("is read when nested inside a group that is not one", () => {
        expect(treeOf("r => r.price === (r.price + (r.active ? 1 : 2))")).toEqual(plusConditional);
    });
});

describe("an interpolated conditional", () => {
    const interpolated = (condition: SerializedExpression) => compare(
        "equals",
        property("name"),
        call("to-string", call("conditional", condition, [value("a"), value("b")])),
        { strict: true }
    );

    it.each<[string, string, SerializedExpression]>([
        ["an array literal before the question mark", 'r => r.name === `${[1].includes(r.price) ? "a" : "b"}`', compare("includes", value([1]), property("price"))],
        ["a bracketed condition", 'r => r.name === `${(r.price > 1) ? "a" : "b"}`', compare("greater-than", property("price"), value(1))],
        ["the whole conditional bracketed", 'r => r.name === `${(r.active ? "a" : "b")}`', isTrue("active")],
    ])("is read with %s", (_, source, condition) => {
        expect(treeOf(source)).toEqual(interpolated(condition));
    });

    it("is not read from a question mark inside a string", () => {
        expect(treeOf('r => r.name === `${"?" + r.name}`'))
            .toEqual(compare("equals", property("name"), call("to-string", call("add", value("?"), [property("name")])), { strict: true }));
    });

    it("refuses an interpolation read only in part", () => {
        expect(treeOf("r => r.name === `${r.price r.name}`")).toEqual(refused("an interpolation this parser reads only part of"));
    });
});

describe("an operator JavaScript binds looser than a comparison", () => {
    it.each(["|", "^", "??", "&"])("refuses an unbracketed %s", (operator) => {
        expect(treeOf(`r => r.price ${operator} 6 === 2`))
            .toEqual(refused("a bitwise or nullish operator compared without brackets, which JavaScript reads the other way round"));
    });
});
