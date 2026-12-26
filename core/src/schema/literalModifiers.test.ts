import { describe, expect, it } from "@jest/globals";
import { s } from "./builder";
import { compiledSchemaToJsonSchema, rehydrateSchemaFromJsonSchema } from "./utils/standardJsonSchema";

const compileWith = <V extends {}>(value: V) => s.define("literalModifiers", { id: s.string().key(), value }).compile();

const valueOf = <V extends {}>(value: V) => {
    const property = compileWith(value).properties.find(candidate => candidate.name === "value");

    if (property == null) {
        throw new Error("value is missing");
    }

    return property;
};

const jsonOf = <V extends {}>(value: V, target: string) => compiledSchemaToJsonSchema(compileWith(value), target);

const rehydratedValueOf = <V extends {}>(value: V) => {
    const rebuilt = rehydrateSchemaFromJsonSchema(jsonOf(value, "draft-2020-12")).compile();
    const property = rebuilt.properties.find(candidate => candidate.name === "value");

    if (property == null) {
        throw new Error("value is missing after rehydrate");
    }

    return property;
};

describe("#105: a literal property keeps its literals through a modifier", () => {
    it.each([
        ["optional number", () => valueOf(s.number(1, 2).optional()).literals, [1, 2]],
        ["optional string", () => valueOf(s.string("a", "b").optional()).literals, ["a", "b"]],
        ["nullable string", () => valueOf(s.string("a", "b").nullable()).literals, ["a", "b"]],
        ["optional and nullable string", () => valueOf(s.string("a", "b").optional().nullable()).literals, ["a", "b"]],
        ["default number", () => valueOf(s.number(1, 2).default(1)).literals, [1, 2]],
        ["indexed string", () => valueOf(s.string("a", "b").index("i")).literals, ["a", "b"]],
        ["tagged string", () => valueOf(s.string("a", "b").tag("t")).literals, ["a", "b"]],
        ["renamed string", () => valueOf(s.string("a", "b").from("stored")).literals, ["a", "b"]],
        ["readonly number", () => valueOf(s.number(1, 2).readonly()).literals, [1, 2]],
        ["a single literal", () => valueOf(s.number(7).optional()).literals, [7]],
    ])("%s", (_label, read, expected) => {
        expect(read()).toEqual(expected);
    });

    it("keeps no literals on a plain optional string", () => {
        expect(valueOf(s.string().optional()).literals).toEqual([]);
    });

    it("keeps no literals on a plain optional number", () => {
        expect(valueOf(s.number().optional()).literals).toEqual([]);
    });
});

describe("#105: an array never takes its items' literals", () => {
    it.each([
        ["plain", () => s.array(s.string("a", "b"))],
        ["optional", () => s.array(s.string("a", "b")).optional()],
        ["nullable", () => s.array(s.string("a", "b")).nullable()],
    ])("%s array, in the builder", (_label, build) => {
        expect(build().literals).toEqual([]);
    });

    it("optional array, in the compiled property", () => {
        expect(valueOf(s.array(s.string("a", "b")).optional()).literals).toEqual([]);
    });

    it("keeps the item literals on the item schema", () => {
        expect(valueOf(s.array(s.string("a", "b")).optional()).innerSchema?.literals).toEqual(["a", "b"]);
    });

    it("an array made from a literal item keeps no literals", () => {
        expect(s.string("a", "b").array().literals).toEqual([]);
    });
});

describe("#105: the JSON Schema of an optional literal", () => {
    it.each([
        ["number", () => jsonOf(s.number(1, 2).optional(), "draft-2020-12"), { type: "number", enum: [1, 2] }],
        ["string", () => jsonOf(s.string("a", "b").optional(), "draft-2020-12"), { type: "string", enum: ["a", "b"] }],
    ])("lists the literals of an optional %s", (_label, build, expected) => {
        expect(build()).toMatchObject({ properties: { value: expected } });
    });

    it("leaves value out of required", () => {
        expect(jsonOf(s.number(1, 2).optional(), "draft-2020-12")).toMatchObject({ required: ["id"] });
    });

    it("adds no enum to an optional string without literals", () => {
        expect(jsonOf(s.string().optional(), "draft-2020-12")).not.toMatchObject({ properties: { value: { enum: expect.anything() } } });
    });
});

describe("#105: a nullable literal accepts null in its JSON Schema", () => {
    it.each([
        ["draft-2020-12", { type: ["string", "null"], enum: ["a", "b", null] }],
        ["draft-07", { type: "string", nullable: true, enum: ["a", "b", null] }],
        ["openapi-3.0", { type: "string", nullable: true, enum: ["a", "b", null] }],
    ])("%s", (target, expected) => {
        expect(jsonOf(s.string("a", "b").nullable(), target)).toMatchObject({ properties: { value: expected } });
    });

    it("adds null only once when nullable and optional", () => {
        expect(jsonOf(s.number(1, 2).optional().nullable(), "draft-2020-12")).toMatchObject({ properties: { value: { enum: [1, 2, null] } } });
    });

    it("does not add null to a literal that is not nullable", () => {
        expect(jsonOf(s.string("a", "b"), "draft-2020-12")).toMatchObject({ properties: { value: { enum: ["a", "b"] } } });
    });

    it("does not change the property's own literals", () => {
        const schema = compileWith(s.string("a", "b").nullable());
        compiledSchemaToJsonSchema(schema, "draft-2020-12");

        expect(schema.properties.find(candidate => candidate.name === "value")?.literals).toEqual(["a", "b"]);
    });

    it("adds no enum to a nullable string without literals", () => {
        expect(jsonOf(s.string().nullable(), "draft-2020-12")).not.toMatchObject({ properties: { value: { enum: expect.anything() } } });
    });
});

describe("#105: a literal survives a JSON Schema round trip", () => {
    it.each([
        ["optional number", () => rehydratedValueOf(s.number(1, 2).optional()), [1, 2], false],
        ["optional string", () => rehydratedValueOf(s.string("a", "b").optional()), ["a", "b"], false],
        ["nullable string", () => rehydratedValueOf(s.string("a", "b").nullable()), ["a", "b"], true],
        ["nullable number", () => rehydratedValueOf(s.number(1, 2).nullable()), [1, 2], true],
    ])("%s", (_label, read, literals, isNullable) => {
        const property = read();

        expect({ literals: property.literals, isNullable: property.isNullable }).toEqual({ literals, isNullable });
    });

    it("keeps an optional literal optional", () => {
        expect(rehydratedValueOf(s.number(1, 2).optional()).isOptional).toBe(true);
    });
});

describe("#105: rehydrating an enum that lists null", () => {
    const rehydrateValue = (value: Record<string, string | boolean | (string | number | null)[]>) => {
        const rebuilt = rehydrateSchemaFromJsonSchema({
            properties: { id: { type: "string", "x-routier": { isKey: true } }, value },
            required: ["id"],
        }).compile();

        return rebuilt.properties.find(candidate => candidate.name === "value");
    };

    it.each([
        ["a string enum", { type: ["string", "null"], enum: ["a", null, "b"] }, ["a", "b"]],
        ["a number enum", { type: ["number", "null"], enum: [null, 1, 2] }, [1, 2]],
        ["an enum of only null", { type: ["string", "null"], enum: [null] }, []],
        ["an empty enum", { type: "string", enum: [] }, []],
        ["a draft-07 nullable enum", { type: "string", nullable: true, enum: ["a", null] }, ["a"]],
    ])("drops null from %s", (_label, value, expected) => {
        expect(rehydrateValue(value)?.literals).toEqual(expected);
    });
});
