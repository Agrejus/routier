import { describe, expect, it } from "@jest/globals";
import { SerializedExpression } from "./types";
import { call, compare, isTrue, property, refused, refusedWith, strictEquals, treeOf, value, variableRefusal } from "./parser.test.helpers";

const lengthOfName = call("length", property("name"));

describe("punctuation inside a string is a value", () => {
    it.each(["(", "-", "["])("reads the string %s", (text) => {
        expect(treeOf(`r => r.name === "${text}"`)).toEqual(strictEquals("name", text));
    });

    it.each([
        ["a comparison operator", 'r => r.active "===" 1', "unexpected token '==='"],
        ["an arithmetic operator", 'r => r.price === 1 "+" 2', "unexpected token '+'"],
    ])("refuses a string standing for %s", (_, source, reason) => {
        expect(treeOf(source)).toEqual(refused(reason));
    });
});

describe("a template interpolating one value", () => {
    it.each([
        ["a number", "r => r.name === `${5}`", "5"],
        ["a string", 'r => r.name === `${"a"}`', "a"],
    ])("reads %s as text", (_, source, expected) => {
        expect(treeOf(source)).toEqual(strictEquals("name", expected));
    });
});

describe("a comparison of two constants that holds drops out", () => {
    it.each([
        ["bigints", "r => 1n === 1n && r.active"],
        ["negative numbers", "r => -1 === -1 && r.active"],
        ["nulls", "r => null === null && r.active"],
        ["undefined", "r => undefined === undefined && r.active"],
        ["void 0", "r => void 0 === undefined && r.active"],
        ["an array loosely equal to a number", "r => [1] == 1 && r.active"],
        ["a regex loosely equal to its text", 'r => /a/ == "/a/" && r.active'],
    ])("between %s", (_, source) => {
        expect(treeOf(source)).toEqual(isTrue("active"));
    });

    it.each([
        ["a false comparison", "r => 1 === 2 && r.active"],
        ["a transformed literal", 'r => "a".toUpperCase() === "a" && r.active'],
    ])("unless it is %s", (_, source) => {
        expect(treeOf(source)).toEqual(refused("comparison requires a schema property on at least one side"));
    });
});

describe("a regex literal", () => {
    it("reads .test as a standalone match", () => {
        expect(treeOf("r => /a/.test(r.name)"))
            .toEqual(compare("equals", call("matches", property("name"), [value({ regex: { source: "a", flags: "" } })]), value(true)));
    });

    it.each([
        ["with nothing after the dot", "r => /a/."],
        ["with another method", "r => /a/.foo(r.name)"],
        ["with the method name as a string", 'r => /a/."test"(r.name)'],
    ])("is a bare value %s", (_, source) => {
        expect(treeOf(source)).toEqual(refused("a filter condition must reference a schema property"));
    });

    it("reads no call from a name that does not follow a dot", () => {
        expect(treeOf("r => r.active === /a/ || test(r.name)")).toEqual(refusedWith(variableRefusal("test")));
    });
});

describe("an array literal", () => {
    it.each<[string, string, SerializedExpression]>([
        ["empty", "r => [].includes(r.price)", compare("includes", value([]), property("price"))],
        ["through optional chaining", "r => [1, 2]?.includes(r.price)", compare("includes", value([1, 2]), property("price"))],
        ["compared whole", 'r => r.tags === ["a"]', compare("equals", property("tags"), value(["a"]), { strict: true })],
    ])("is read %s", (_, source, expected) => {
        expect(treeOf(source)).toEqual(expected);
    });

    it.each([
        ["a property element", "r => [r.price].includes(r.price)", "a non-literal element in an array literal"],
        ["a transformed element", 'r => ["A".toLowerCase()].includes(r.name)', "a non-literal element in an array literal"],
        ["elements with no comma", "r => [1 2].includes(r.price)", "expected ']'"],
        ["another method", "r => [1].push(r.price)", "'.push' on an array literal"],
        ["the method name as a string", 'r => [1]."includes"(r.price)', "'.includes' on an array literal"],
        ["a method call argument", 'r => [1].includes(r.name.startsWith("a"))', "nested method call inside .includes()"],
        ["an arithmetic argument", "r => [1].includes((r.price + 1))", "arithmetic inside .includes()"],
        ["a conditional argument", "r => [1].includes((r.active ? 1 : 2))", "arithmetic inside .includes()"],
        ["a literal argument", 'r => ["a"].includes("a")', ".includes() on a non-property target"],
    ])("refuses %s", (_, source, reason) => {
        expect(treeOf(source)).toEqual(refused(reason));
    });
});

describe("a comparator method on a property", () => {
    it.each([
        ["an arithmetic argument", "r => r.name.startsWith((r.price + 1))", "arithmetic inside .startsWith()"],
        ["a conditional argument", 'r => r.name.startsWith((r.active ? "a" : "b"))', "arithmetic inside .startsWith()"],
        ["a method call argument", 'r => r.name.startsWith(r.other.endsWith("a"))', "nested method call inside .startsWith()"],
        ["a non-boolean comparison", 'r => r.name.startsWith("a") > true', "comparing a method call to a non-boolean"],
        ["a number compared for equality", 'r => r.name.startsWith("a") === 5', "comparing a method call to a non-boolean"],
        ["startsWith on a length", 'r => r.name.length.startsWith("1")', "'.length' with startsWith/endsWith/includes"],
        ["endsWith on a length", 'r => r.name.length.endsWith("1")', "'.length' with startsWith/endsWith/includes"],
        ["includes on a length", 'r => r.name.length.includes("1")', "'.length' with startsWith/endsWith/includes"],
        ["a method call inside arithmetic", '(r) => (r.name.startsWith("a") + r.price) === 2', "a method call inside arithmetic"],
    ])("refuses %s", (_, source, reason) => {
        expect(treeOf(source)).toEqual(refused(reason));
    });

    it("folds a comparison with false into negation", () => {
        expect(treeOf('r => r.name.startsWith("a") === false'))
            .toEqual(compare("starts-with", property("name"), value("a"), { negated: true }));
    });

    it("leaves its argument unconverted", () => {
        expect(treeOf("r => r.name.includes(5)")).toEqual(compare("includes", property("name"), value(5)));
    });
});

describe("a call on a bracketed property", () => {
    it.each<[string, string, SerializedExpression]>([
        ["startsWith", 'r => (r.name).startsWith("a")', compare("starts-with", property("name"), value("a"))],
        [
            "a locale transform",
            'r => (r.name).toLocaleLowerCase() === "a"',
            compare("equals", call("to-lower-case", property("name"), [value("en-US")]), value("a"), { strict: true })
        ],
    ])("reads %s", (_, source, expected) => {
        expect(treeOf(source)).toEqual(expected);
    });

    it.each([
        ["an arithmetic argument", "r => (r.name).startsWith((r.price + 1))", "'.startsWith()' on that argument"],
        ["a property argument", "r => (r.name).startsWith(r.other)", ".startsWith() comparing two schema properties"],
        ["a computed receiver", 'r => (r.name + "x").startsWith("a")', "arithmetic used as a condition rather than compared"],
        ["an unknown member", "r => (r.name).foo > 1", "a property that is not a boolean used as a condition on its own"],
        ["a member named by a string", 'r => (r.name)."length" > 1', "a property that is not a boolean used as a condition on its own"],
        ["a dot at the end", "r => (r.name).", "a property that is not a boolean used as a condition on its own"],
        ["length called as a method", "r => (r.name).length() > 1", "a property that is not a boolean used as a condition on its own"],
    ])("refuses %s", (_, source, reason) => {
        expect(treeOf(source)).toEqual(refused(reason));
    });
});

describe("transforms on a property", () => {
    it.each<[string, string, SerializedExpression[]]>([
        ["toLocaleLowerCase", 'r => r.name.toLocaleLowerCase() === "a"', [value("en-US")]],
        ["toLowerCase", 'r => r.name.toLowerCase() === "a"', []],
    ])("passes the locale of %s as the call's argument", (_, source, args) => {
        expect(treeOf(source)).toEqual(compare("equals", call("to-lower-case", property("name"), args), value("a"), { strict: true }));
    });

    it("reads no transform from a name that does not follow a dot", () => {
        expect(treeOf('r => r.name === "A" || toLowerCase()')).toEqual(refusedWith(variableRefusal("toLowerCase")));
    });
});

describe("length", () => {
    it.each<[string, string, SerializedExpression]>([
        ["compared", "r => r.name.length > 1", compare("greater-than", lengthOfName, value(1))],
        ["standing alone", "r => r.name.length", compare("greater-than", lengthOfName, value(0))],
    ])("of a string is read %s", (_, source, expected) => {
        expect(treeOf(source)).toEqual(expected);
    });

    it.each([
        ["a number property", "r => r.price.length > 1", "price.length"],
        ["a missing property", "r => r.foo.length > 1", "foo.length"],
    ])("is not read on %s", (_, source, path) => {
        expect(treeOf(source)).toEqual(refusedWith(`Error parsing query, could not find PropertyInfo for path: ${path}`));
    });
});

describe("comparison building", () => {
    it.each<[string, string, SerializedExpression]>([
        [
            "a conditional on the right",
            "r => r.price === (r.active ? 1 : 2)",
            compare("equals", property("price"), call("conditional", isTrue("active"), [value(1), value(2)]), { strict: true })
        ],
        ["a loose comparison with the property on the right", 'r => "5" == r.price', compare("equals", property("price"), value(5))],
        ["an order comparison with the property on the right", "r => 5 > r.price", compare("less-than", property("price"), value(5))],
    ])("reads %s", (_, source, expected) => {
        expect(treeOf(source)).toEqual(expected);
    });

    it.each([
        ["arithmetic with no property", "r => 1 + 2 === 3", "arithmetic that references no schema property"],
        ["a number property alone", "r => r.price", "a property that is not a boolean used as a condition on its own"],
        ["arithmetic alone", "r => r.price + 1", "arithmetic used as a condition rather than compared"],
        ["a conditional alone", "r => { const v = r.active ? 1 : 2; return v }", "arithmetic used as a condition rather than compared"],
    ])("refuses %s", (_, source, reason) => {
        expect(treeOf(source)).toEqual(refused(reason));
    });
});

describe("a loose comparison with null keeps null", () => {
    it.each(["tags", "active", "price", "meta", "doc", "vec"])("for %s", (path) => {
        expect(treeOf(`r => r.${path} == null`)).toEqual(compare("equals", property(path), value(null)));
    });
});
