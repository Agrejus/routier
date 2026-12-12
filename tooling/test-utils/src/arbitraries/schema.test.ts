import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { schemaShape } from "./schema";

describe("schemaShape", () => {
    it("gives every shape exactly one key, named id", () => {
        fc.assert(fc.property(schemaShape, shape => {
            expect(shape.schema.idProperties.map(property => property.name)).toEqual(["id"]);
        }));
    });

    it("never gives two root properties the same stored name", () => {
        fc.assert(fc.property(schemaShape, shape => {
            const stored = shape.schema.properties.filter(property => property.parent == null).map(property => property.from ?? property.name);

            expect(new Set(stored).size).toBe(stored.length);
        }));
    });

    it("prints a shape by its name", () => {
        fc.assert(fc.property(schemaShape, shape => {
            expect(fc.stringify(shape)).toBe(shape.name);
        }));
    });

    it("mixes catalog shapes with composites of up to three catalog specs", () => {
        const names = fc.sample(schemaShape, { numRuns: 300, seed: 5 }).map(shape => shape.name);

        expect([names.some(name => name.includes(" [")), names.some(name => name.startsWith("id,") || name.includes(",id"))]).toEqual([true, true]);
    });

    it("reuses one compiled schema for one composite", () => {
        const first = fc.sample(schemaShape, { numRuns: 50, seed: 3 });
        const second = fc.sample(schemaShape, { numRuns: 50, seed: 3 });

        expect(second.every((shape, index) => shape.schema === first[index]?.schema)).toBe(true);
    });
});
