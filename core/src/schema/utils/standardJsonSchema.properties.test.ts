import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { SchemaTypes } from "../types";
import { compiledSchemaToJsonSchema } from "./standardJsonSchema";
import { Entity, entityFor } from "@routier/test-utils/arbitraries/entity";
import { SchemaShape, schemaShape } from "@routier/test-utils/arbitraries/schema";

type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

type JsonRecord = { readonly [key: string]: JsonValue };

type Breaker = { readonly rule: string; readonly apply: (instance: JsonRecord) => JsonRecord };

type SchemaProperty = SchemaShape["schema"]["properties"][number];

const TARGETS = [
    { target: "draft-2020-12", validator: new Ajv2020({ allErrors: true }) },
    { target: "draft-07", validator: new Ajv({ allErrors: true }) },
] as const;

TARGETS.forEach(({ validator }) => {
    addFormats(validator);
    validator.addKeyword("x-routier");
});

const validatorsByShape = new Map<string, readonly ((instance: JsonRecord) => boolean)[]>();

const validatorsFor = (shape: SchemaShape): readonly ((instance: JsonRecord) => boolean)[] => {
    const existing = validatorsByShape.get(shape.name);

    if (existing != null) {
        return existing;
    }

    const validators = TARGETS.map(({ target, validator }) => {
        const validate = validator.compile(compiledSchemaToJsonSchema(shape.schema, target, false));

        return (instance: JsonRecord): boolean => validate(instance);
    });

    validatorsByShape.set(shape.name, validators);

    return validators;
};

const instanceOf = (shape: SchemaShape, entity: Entity): JsonRecord => JSON.parse(JSON.stringify(shape.schema.prepare({ ...entity })));

const without = (instance: JsonRecord, key: string): JsonRecord =>
    Object.fromEntries(Object.entries(instance).filter(([name]) => name !== key));

const wrongTypeFor = (property: SchemaProperty): JsonValue =>
    property.type === SchemaTypes.String || property.type === SchemaTypes.Date ? 0 : "0";

const outsideLiterals = (property: SchemaProperty): JsonValue =>
    property.type === SchemaTypes.Number ? Math.max(...property.literals) + 1 : `${property.literals.join("")}-outside`;

const breakersFor = (property: SchemaProperty): Breaker[] => {
    const key = property.from ?? property.name;
    const set = (value: JsonValue): Breaker["apply"] => instance => ({ ...instance, [key]: value });
    const breakers: Breaker[] = [{ rule: `${key} has the wrong type`, apply: set(wrongTypeFor(property)) }];

    if (property.isNullable === false) {
        breakers.push({ rule: `${key} is null`, apply: set(null) });
    }

    if (property.isNullable === false && property.isOptional === false) {
        breakers.push({ rule: `${key} is missing`, apply: instance => without(instance, key) });
    }

    if (property.literals.length > 0) {
        breakers.push({ rule: `${key} is not one of its literals`, apply: set(outsideLiterals(property)) });
    }

    return breakers;
};

const shapeWithEntity = schemaShape.chain(shape => fc.tuple(fc.constant(shape), entityFor(shape.schema)));

describe("standard JSON Schema over generated shapes and entities", () => {
    it("accepts every entity that fits the schema, for every target", () => {
        fc.assert(fc.property(shapeWithEntity, ([shape, entity]) => {
            const instance = instanceOf(shape, entity);

            expect(validatorsFor(shape).map(validate => validate(instance))).toEqual(TARGETS.map(() => true));
        }));
    });

    it("rejects an entity that breaks one rule of a root property, for every target", () => {
        fc.assert(fc.property(shapeWithEntity, ([shape, entity]) => {
            const instance = instanceOf(shape, entity);
            const accepted = shape.schema.properties
                .filter(property => property.parent == null)
                .flatMap(breakersFor)
                .filter(breaker => validatorsFor(shape).some(validate => validate(breaker.apply(instance))))
                .map(breaker => breaker.rule);

            expect(accepted).toEqual([]);
        }));
    });
});
