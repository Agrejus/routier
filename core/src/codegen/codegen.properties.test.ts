import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { isDeepStrictEqual } from "node:util";
import { HashType } from "../schema";
import { Entity, EntityValue, entityFor, isEntity } from "@routier/test-utils/arbitraries/entity";
import { SchemaShape, schemaShape } from "@routier/test-utils/arbitraries/schema";

const TRACKING_KEYS = new Set(["__tracking__", "__changeTracking__", "__proxy__"]);

const plain = (value: EntityValue): EntityValue => {
    if (value instanceof Date) {
        return new Date(value.getTime());
    }

    if (Array.isArray(value)) {
        return value.map(plain);
    }

    return isEntity(value) ? plainEntity(value) : value;
};

const plainEntity = (entity: Entity): Entity =>
    Object.fromEntries(Object.entries(entity).filter(([key]) => TRACKING_KEYS.has(key) === false).map(([key, inner]) => [key, plain(inner)]));

const nonNullLeaves = (entity: Entity): Entity =>
    Object.fromEntries(Object.entries(entity)
        .map(([key, value]): [string, EntityValue] => [key, isEntity(value) ? nonNullLeaves(value) : value])
        .filter(([, value]) => value !== null && (isEntity(value) === false || Object.keys(value).length > 0)));

const referencesOf = (value: EntityValue, found: object[] = []): object[] => {
    if (value === null || typeof value !== "object") {
        return found;
    }

    found.push(value);

    const children = Array.isArray(value) ? value : isEntity(value) ? Object.values(plainEntity(value)) : [];

    children.forEach(child => referencesOf(child, found));

    return found;
};

const nonKeyNames = (shape: SchemaShape, entity: Entity, other: Entity): string[] => {
    const keys = new Set(shape.schema.idProperties.map(property => property.name));

    return [...new Set([...Object.keys(entity), ...Object.keys(other)])].filter(name => keys.has(name) === false);
};

const withValueFrom = (entity: Entity, other: Entity, name: string): Entity => {
    const rest = Object.fromEntries(Object.entries(entity).filter(([key]) => key !== name));
    const replacement = other[name];

    return replacement === undefined ? rest : { ...rest, [name]: plain(replacement) };
};

const shapeWithEntity = schemaShape.chain(shape => fc.tuple(fc.constant(shape), entityFor(shape.schema)));

const shapeWithTwoEntities = schemaShape.chain(shape => fc.tuple(fc.constant(shape), entityFor(shape.schema), entityFor(shape.schema)));

describe("generator invariants over generated shapes and entities", () => {
    it("roundtrip: deserialize(preprocess(x)) equals x", () => {
        fc.assert(fc.property(shapeWithEntity, ([{ schema }, entity]) => {
            const wire = schema.preprocess(plainEntity(entity));

            expect(plain(schema.deserialize(plain(wire)))).toEqual(entity);
        }));
    });

    it("clone-isolation: a clone equals the original and shares no reference with it", () => {
        fc.assert(fc.property(shapeWithEntity, ([{ schema }, entity]) => {
            const original = plainEntity(entity);
            const cloned = schema.clone(original);
            const shared = new Set(referencesOf(original));

            expect(plain(cloned)).toEqual(entity);
            expect(referencesOf(cloned).filter(reference => shared.has(reference))).toEqual([]);
        }));
    });

    it("compare-reflexive: an entity compares equal to itself and to its clone", () => {
        fc.assert(fc.property(shapeWithEntity, ([{ schema }, entity]) => {
            expect(schema.compare(entity, entity)).toBe(true);
            expect(schema.compare(schema.clone(plainEntity(entity)), entity)).toBe(true);
        }));
    });

    it("compare-discriminates: replacing one non-key value compares equal exactly when the values are equal", () => {
        fc.assert(fc.property(shapeWithTwoEntities, ([shape, entity, other]) => {
            const wrong = nonKeyNames(shape, entity, other).filter(name => {
                const changed = withValueFrom(entity, other, name);

                return shape.schema.compare(changed, entity) !== isDeepStrictEqual(changed, entity);
            });

            expect(wrong).toEqual([]);
        }));
    });

    it("hash-stable: a clone hashes like the original", () => {
        fc.assert(fc.property(shapeWithEntity, ([{ schema }, entity]) => {
            const cloned = schema.clone(plainEntity(entity));

            expect(schema.hash(cloned, HashType.Object)).toBe(schema.hash(entity, HashType.Object));
            expect(schema.hash(cloned, HashType.Ids)).toBe(schema.hash(entity, HashType.Ids));
        }));
    });

    it("hash-discriminates: replacing one non-key value with a different one changes the object hash", () => {
        fc.assert(fc.property(shapeWithTwoEntities, ([shape, entity, other]) => {
            const baseline = shape.schema.hash(entity, HashType.Object);
            const colliding = nonKeyNames(shape, entity, other).filter(name => {
                const changed = withValueFrom(entity, other, name);

                return isDeepStrictEqual(changed, entity) === false && shape.schema.hash(changed, HashType.Object) === baseline;
            });

            expect(colliding).toEqual([]);
        }));
    });

    it("enrich-defaults: absent defaulted properties are filled and present ones survive", () => {
        fc.assert(fc.property(shapeWithEntity, ([{ schema }, entity]) => {
            const defaulted = schema.properties.filter(property => property.parent == null && property.defaultValue != null);
            const keysOnly = Object.fromEntries(schema.idProperties.map(property => [property.name, entity[property.name]]));
            const filled = schema.enrich(keysOnly, "diff");
            const kept = schema.enrich(plainEntity(entity), "diff");

            expect(defaulted.filter(property => filled[property.name] === undefined).map(property => property.name)).toEqual([]);
            expect(Object.fromEntries(defaulted.map(property => [property.name, kept[property.name]])))
                .toEqual(Object.fromEntries(defaulted.map(property => [property.name, entity[property.name]])));
        }));
    });

    it("enrich-idempotent: enriching twice equals enriching once", () => {
        fc.assert(fc.property(shapeWithEntity, ([{ schema }, entity]) => {
            const once = plain(schema.enrich(plainEntity(entity), "diff"));
            const twice = plain(schema.enrich(plain(once), "diff"));

            expect(twice).toEqual(once);
        }));
    });

    it("merge-total: merging into an empty destination reproduces every non-null leaf of the source", () => {
        fc.assert(fc.property(shapeWithEntity, ([{ schema }, entity]) => {
            const destination: Entity = {};

            schema.merge(destination, plainEntity(entity));

            expect(plain(destination)).toEqual(nonNullLeaves(entity));
        }));
    });

    it("strip-removes: strip output holds no key or unmapped property", () => {
        fc.assert(fc.property(shapeWithEntity, ([{ schema }, entity]) => {
            const stripped = schema.strip(plainEntity(entity));
            const removed = schema.properties
                .filter(property => property.parent == null && (property.isKey || property.isIdentity || property.isUnmapped))
                .map(property => property.from ?? property.name);

            expect(removed.filter(name => name in stripped)).toEqual([]);
        }));
    });
});
