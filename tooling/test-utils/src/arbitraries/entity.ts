import fc from "fast-check";
import { PropertyInfo, SchemaTypes } from "@routier/core/schema";
import type { ShapeCase } from "../shapeCatalog";

export type EntityValue = string | number | boolean | null | Date | readonly EntityValue[] | Entity;

export type Entity = { readonly [name: string]: EntityValue };

type SchemaProperty = ShapeCase["schema"]["properties"][number];

type Field = readonly [string, EntityValue];

const MIN_DATE = new Date("0001-01-01T00:00:00.000Z");
const MAX_DATE = new Date("9999-12-31T23:59:59.999Z");

const numberValue: fc.Arbitrary<EntityValue> = fc.oneof(
    fc.integer(),
    fc.double({ noNaN: true, noDefaultInfinity: true }).map(value => (value === 0 ? 0 : value)),
);

const stringValue: fc.Arbitrary<EntityValue> = fc.oneof(fc.string(), fc.string({ unit: "binary" }));

export const isEntity = (value: EntityValue): value is Entity =>
    value !== null && typeof value === "object" && value instanceof Date === false && Array.isArray(value) === false;

const isField = (field: Field | null): field is Field => field !== null;

const recordFor = (properties: readonly SchemaProperty[]): fc.Arbitrary<Entity> =>
    fc.tuple(...properties.map(fieldFor)).map(fields => Object.fromEntries(fields.filter(isField)));

const fieldFor = (property: SchemaProperty): fc.Arbitrary<Field | null> => {
    const field = valueFor(property).map((value): Field => [property.name, value]);

    return property.isOptional ? fc.option(field, { nil: null }) : field;
};

const itemOf = (property: SchemaProperty): SchemaProperty => {
    if (property.innerSchema == null) {
        throw new Error(`entityFor found no element type on array property '${property.name}'`);
    }

    return new PropertyInfo(property.innerSchema, "item", property);
};

const baseValueFor = (property: SchemaProperty): fc.Arbitrary<EntityValue> => {
    if (property.literals.length > 0) {
        return fc.constantFrom<EntityValue>(...property.literals);
    }

    switch (property.type) {
        case SchemaTypes.String:
            return stringValue;
        case SchemaTypes.Number:
            return numberValue;
        case SchemaTypes.Boolean:
            return fc.boolean();
        case SchemaTypes.Date:
            return fc.date({ min: MIN_DATE, max: MAX_DATE, noInvalidDate: true });
        case SchemaTypes.Array:
            return fc.array(valueFor(itemOf(property)), { maxLength: 4 });
        case SchemaTypes.Object:
            return recordFor(property.children);
        default:
            throw new Error(`entityFor cannot generate a ${property.type} property ('${property.name}')`);
    }
};

const valueFor = (property: SchemaProperty): fc.Arbitrary<EntityValue> => {
    const base = baseValueFor(property);

    return property.isNullable ? fc.option(base, { nil: null }) : base;
};

export const entityFor = (schema: Pick<ShapeCase["schema"], "properties">): fc.Arbitrary<Entity> =>
    recordFor(schema.properties.filter(property => property.parent == null));
