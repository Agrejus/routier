import fc from "fast-check";
import { s } from "@routier/core/schema";
import { PropertyList, SHAPE_SPECS, ShapeCase, ShapeSpec, shapeCatalog } from "../shapeCatalog";

export type SchemaShape = {
    readonly name: string;
    readonly schema: ShapeCase["schema"];
    readonly [fc.toStringMethod]: () => string;
};

const KEY_NAME = "id";

const shapeOf = (name: string, schema: ShapeCase["schema"]): SchemaShape => ({ name, schema, [fc.toStringMethod]: () => name });

const compiled = new Map<string, SchemaShape>();

const prefixed = (spec: ShapeSpec, index: number): PropertyList =>
    spec.properties.map(([name, factory]) => [`p${index}_${name}`, factory]);

const compose = (specs: readonly ShapeSpec[], keyPosition: number): SchemaShape => {
    const properties = specs.flatMap(prefixed);
    const ordered: PropertyList = [
        ...properties.slice(0, keyPosition),
        [KEY_NAME, () => s.string().key()],
        ...properties.slice(keyPosition),
    ];
    const name = ordered.map(([propertyName]) => propertyName).join(",") + `|${specs.map(spec => spec.name).join(",")}`;
    const existing = compiled.get(name);

    if (existing != null) {
        return existing;
    }

    const definition = Object.fromEntries(ordered.map(([propertyName, factory]) => [propertyName, factory()]));
    const shape = shapeOf(name, s.define(`composite_${compiled.size}`, definition).compile());

    compiled.set(name, shape);

    return shape;
};

const hasDistinctWireNames = (shape: SchemaShape): boolean => {
    const roots = shape.schema.properties.filter(property => property.parent == null);

    return new Set(roots.map(property => property.from ?? property.name)).size === roots.length;
};

const compositeShape: fc.Arbitrary<SchemaShape> = fc
    .shuffledSubarray([...SHAPE_SPECS], { minLength: 1, maxLength: 3 })
    .chain(specs => {
        const width = specs.reduce((total, spec) => total + spec.properties.length, 0);

        return fc.integer({ min: 0, max: width }).map(keyPosition => compose(specs, keyPosition));
    })
    .filter(hasDistinctWireNames);

const catalogShape: fc.Arbitrary<SchemaShape> = fc.constantFrom(...shapeCatalog().map(shapeCase => shapeOf(shapeCase.name, shapeCase.schema)));

export const schemaShape: fc.Arbitrary<SchemaShape> = fc.oneof(catalogShape, compositeShape);
