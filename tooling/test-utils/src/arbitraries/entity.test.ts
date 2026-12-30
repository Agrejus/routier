import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { s } from "@routier/core/schema";
import { Entity, EntityValue, entityFor, isEntity } from "./entity";

const schema = s.define("entity_arbitrary", {
    id: s.string().key(),
    text: s.string(),
    count: s.number(),
    flag: s.boolean(),
    at: s.date(),
    level: s.string("low", "high"),
    maybe: s.string().nullable(),
    later: s.number().optional(),
    list: s.array(s.date()),
    nested: s.object({ inner: s.object({ value: s.string() }) }),
}).compile();

const sample = (count: number): Entity[] => fc.sample(entityFor(schema), { numRuns: count, seed: 11 });

const valuesOf = (entities: readonly Entity[], name: string): EntityValue[] =>
    entities.flatMap(entity => (name in entity ? [entity[name] ?? null] : []));

describe("entityFor", () => {
    it("fills every required root property and nothing else", () => {
        fc.assert(fc.property(entityFor(schema), entity => {
            const names = Object.keys(entity).filter(name => name !== "later").sort();

            expect(names).toEqual(["at", "count", "flag", "id", "level", "list", "maybe", "nested", "text"]);
        }));
    });

    it("gives each property a value of its own type", () => {
        fc.assert(fc.property(entityFor(schema), entity => {
            expect([typeof entity.text, typeof entity.count, typeof entity.flag, entity.at instanceof Date]).toEqual(["string", "number", "boolean", true]);
        }));
    });

    it("keeps literal properties to their literals", () => {
        expect([...new Set(valuesOf(sample(100), "level"))].sort()).toEqual(["high", "low"]);
    });

    it("sometimes leaves a nullable property null and an optional one out", () => {
        const entities = sample(200);

        expect([valuesOf(entities, "maybe").includes(null), entities.some(entity => "later" in entity === false)]).toEqual([true, true]);
    });

    it("never generates NaN, an infinity, negative zero or an invalid date", () => {
        fc.assert(fc.property(entityFor(schema), entity => {
            const count = entity.count;
            const at = entity.at;

            expect([Number.isFinite(count), Object.is(count, -0), at instanceof Date && Number.isNaN(at.getTime())]).toEqual([true, false, false]);
        }));
    });

    it("builds arrays of the element type and nested objects of their children", () => {
        fc.assert(fc.property(entityFor(schema), entity => {
            const list = entity.list;
            const nested = entity.nested;

            expect(Array.isArray(list) && list.every(item => item instanceof Date)).toBe(true);
            expect(nested !== undefined && isEntity(nested) && Object.keys(nested)).toEqual(["inner"]);
        }));
    });

    it("refuses a property type it cannot generate", () => {
        const vectors = s.define("entity_arbitrary_vector", { id: s.string().key(), embedding: s.vector(3) }).compile();

        expect(() => entityFor(vectors)).toThrow("entityFor cannot generate a Vector property ('embedding')");
    });
});

describe("isEntity", () => {
    it.each<[string, EntityValue, boolean]>([
        ["a record", { value: 1 }, true],
        ["null", null, false],
        ["a date", new Date(0), false],
        ["an array", [1], false],
        ["a string", "x", false],
    ])("says whether %s is an entity", (_label, value, expected) => {
        expect(isEntity(value)).toBe(expected);
    });
});
