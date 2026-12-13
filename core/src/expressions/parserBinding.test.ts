import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { s } from "../schema";
import { logger } from "../utilities";
import { toExpression } from "./parser";
import { REDACTED } from "./redact";
import { SerializedExpression } from "./types";
import {
    ProbeParams, call, compare, fromSource, isTrue, paramPathRefusal, property, refused, refusedWith, selectionOf, strictEquals, treeOf, value, variableRefusal
} from "./parser.test.helpers";

const propertyMissing = (path: string) => refusedWith(`Error parsing query, could not find PropertyInfo for path: ${path}`);

describe("params", () => {
    it.each<[string, string, ProbeParams, SerializedExpression]>([
        ["a bracket inside a params chain", "([r, p]) => r.name === p[p.key]", { key: "name", name: "x" }, refused("bracket access '[p]'")],
        ["a bracket holding an entity property", '([r, p]) => r[r.name] === "x"', {}, refused("bracket access '[r]'")],
        ["a bracket holding a destructured param", '([r, { field }]) => r[field] === "x"', { field: "name" }, strictEquals("name", "x")],
        [
            "a bracket holding a missing path below a destructured param",
            '([r, { field }]) => r[field.missing] === "x"',
            { field: "name" },
            refusedWith(paramPathRefusal("field.field.missing", '{"field":"name"}'))
        ],
        ["a bracket naming a non-string", '([r, p]) => r[p.a.b] === "x"', { a: { b: 5 } }, propertyMissing("a.b")],
        ["the whole params object", "([r, p]) => p === 1", {}, refusedWith(paramPathRefusal("p", "{}"))],
        ["a transformed param compared to a literal", '([r, p]) => p.name.toLowerCase() === "a"', { name: "A" }, refused("comparison requires a schema property on at least one side")],
        ["a literal compared to a transformed param", '([r, p]) => "a" === p.name.toLowerCase()', { name: "A" }, refused("comparison requires a schema property on at least one side")],
        ["a transformed param that would match", '([r, p]) => p.x.toUpperCase() === "a" && r.active', { x: "a" }, refused("comparison requires a schema property on at least one side")],
        ["a param on the left no row satisfies", "([r, p]) => p.x === 1 && r.active", { x: 2 }, refused("a params comparison no row satisfies")],
        ["a param on the right no row satisfies", "([r, p]) => 1 === p.x && r.active", { x: 2 }, refused("a params comparison no row satisfies")],
        ["a missing param compared to a literal", "([r, p]) => p.missing === 1 && r.active", {}, refusedWith(paramPathRefusal("p.missing", "{}"))],
        ["a missing destructured param compared to a literal", "([r, { a }]) => a === 1 && r.active", {}, refusedWith(paramPathRefusal("params.a", "{}"))],
        ["a missing destructured param compared to a property", "([r, { a }]) => r.price === a", {}, refusedWith(paramPathRefusal("params.a", "{}"))],
        ["a param argument to a bracketed startsWith", "([r, p]) => (r.name).startsWith(p.x)", { x: "a" }, compare("starts-with", property("name"), value("a"))],
        ["a path through null", "([r, p]) => r.name === p.a.b", { a: null }, refusedWith(paramPathRefusal("p.a.b", '{"a":null}'))],
        ["a path through a string", "([r, p]) => r.name === p.a.length", { a: "xyz" }, refusedWith(paramPathRefusal("p.a.length", '{"a":"xyz"}'))],
        ["an empty params slot", "([r, ]) => r.price === 1", {}, strictEquals("price", 1)],
    ])("reads %s", (_, source, params, expected) => {
        expect(treeOf(source, params)).toEqual(expected);
    });

    it("leaves a params name unbound when no params are passed", () => {
        const schema = s.define("parser_unbound_params", { id: s.string().key(), price: s.number() }).compile();

        expect(toExpression(schema, fromSource("([r, p]) => r.price === p.x")))
            .toEqual(expect.objectContaining({ reason: variableRefusal("p") }));
    });

    it("re-reads a bracket chosen by a param inside an interpolation", () => {
        const source = "([r, p]) => r.name === `${r[p.field]}`";
        const interpolating = (path: string) => compare("equals", property("name"), call("to-string", property(path)), { strict: true });

        expect([treeOf(source, { field: "other" }), treeOf(source, { field: "id" })])
            .toEqual([interpolating("other"), interpolating("id")]);
    });
});

describe("the parameter list", () => {
    it.each<[string, string, SerializedExpression]>([
        ["a number", "(5) => true", refused("parameter '5'")],
        ["an empty pattern", "({}) => true", { type: "empty" }],
        ["a string key", '({ "a": x }) => x === 1', refused("destructured key 'a'")],
        ["keys with no comma", '({ name price }) => name === "a"', refused("expected '}'")],
        ["leading whitespace before a function", "  function (r) { return r.price === 5 }", strictEquals("price", 5)],
        ["function text inside a string", 'r => r.name === "function (x"', strictEquals("name", "function (x")],
        ["a function with no closing bracket", "function (r { return r.price === 5 }", refusedWith("Invalid Function")],
        ["no space around the arrow", "r=>r.price===1", strictEquals("price", 1)],
        ["only a closing bracket", "r) => r.active", isTrue("active")],
        ["only an opening bracket", "(r => r.active", refused("parameter '('")],
    ])("reads %s", (_, source, expected) => {
        expect(treeOf(source)).toEqual(expected);
    });

    it("binds no params in a selector", () => {
        expect(selectionOf("([r, p]) => p.x")).toEqual({ kind: "not-parsable", reason: variableRefusal("p") });
    });
});

describe("the template cache", () => {
    let warn: jest.SpiedFunction<typeof logger.warn>;

    beforeEach(() => {
        warn = jest.spyOn(logger, "warn").mockImplementation(() => undefined);
    });

    afterEach(() => {
        warn.mockRestore();
    });

    it("warns once when a cached template fails to bind", () => {
        const schema = s.define("parser_bind_failure", { id: s.string().key(), price: s.number() }).compile();
        const filter = fromSource("([r, p]) => r.price === p.x");

        toExpression(schema, filter, { x: 1 });
        toExpression(schema, filter, {});

        expect(warn).toHaveBeenCalledTimes(1);
    });

    it("warns with the params of a schema holding nothing sensitive", () => {
        const schema = s.define("parser_plain_warning", { id: s.string().key(), price: s.number() }).compile();
        const params = { x: "y" };

        toExpression(schema, fromSource("([r, p]) => r.price"), params);

        expect(warn).toHaveBeenCalledWith("Error parsing expression", expect.objectContaining({ params }));
    });

    it("redacts the params of a schema holding something sensitive", () => {
        const schema = s.define("parser_sensitive_warning", { id: s.string().key(), pin: s.string().sensitive() }).compile();

        toExpression(schema, fromSource("([r, p]) => r.pin"), { x: "y" });

        expect(warn).toHaveBeenCalledWith("Error parsing expression", expect.objectContaining({ params: REDACTED }));
    });

    it("hands out a fresh property node from a cached template", () => {
        const schema = s.define("parser_cloned_template", { id: s.string().key(), price: s.number() }).compile();
        const filter = fromSource("r => r.price === 1");

        const first = toExpression(schema, filter);
        const second = toExpression(schema, filter);

        expect(second.left).not.toBe(first.left);
    });
});
