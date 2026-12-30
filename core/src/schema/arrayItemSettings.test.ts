import { describe, expect, it } from "@jest/globals";
import { s } from "./builder";
import { SchemaArray } from "./property/types/SchemaArray";
import { SchemaDefault } from "./property/modifiers/SchemaDefault";
import { SchemaDeserialize } from "./property/modifiers/SchemaDeserialize";
import { SchemaIdentity } from "./property/modifiers/SchemaIdentity";
import { SchemaKey } from "./property/modifiers/SchemaKey";
import { SchemaNullable } from "./property/modifiers/SchemaNullable";
import { SchemaOptional } from "./property/modifiers/SchemaOptional";
import { SchemaReadonly } from "./property/modifiers/SchemaReadonly";
import { SchemaSerialize } from "./property/modifiers/SchemaSerialize";
import { SchemaTypes } from "./types";

const valueOf = <V extends {}>(value: V) => {
    const property = s.define("arrayItemSettings", { id: s.string().key(), value }).compile().properties.find(candidate => candidate.name === "value");

    if (property == null) {
        throw new Error("value is missing");
    }

    return property;
};

const serializer = (value: string) => `stored:${value}`;
const deserializer = (value: string | number) => String(value).replace("stored:", "");

type Flags = { isOptional: boolean; isNullable: boolean; isKey: boolean; isIdentity: boolean; isReadonly: boolean };
type FlagName = keyof Flags;
type Built = Flags & { innerSchema?: Flags };

const flagged: [string, () => Built, FlagName][] = [
    ["optional", () => s.array(new SchemaOptional<string, never>(s.string())), "isOptional"],
    ["nullable", () => s.array(new SchemaNullable<string, never>(s.string())), "isNullable"],
    ["key", () => s.array(new SchemaKey<string, never>(s.string())), "isKey"],
    ["identity", () => s.array(new SchemaIdentity<string, never>(s.string())), "isIdentity"],
    ["readonly", () => s.array(new SchemaReadonly<string, never>(s.string())), "isReadonly"],
    ["key through tag", () => s.string().key().tag("t").array(), "isKey"],
];

describe("#120: an array does not take its item's flags", () => {
    it.each(flagged)("%s item gives a plain array", (_label, build, flag) => {
        expect(build()[flag]).toBe(false);
    });

    it.each(flagged)("%s item keeps the flag on the item schema", (_label, build, flag) => {
        expect(build().innerSchema?.[flag]).toBe(true);
    });
});

describe("#120: an array does not take its item's values", () => {
    it("has no default from a defaulted item", () => {
        const array = s.array(new SchemaDefault<string, undefined, never>("x", undefined, s.string()));

        expect({ outer: array.defaultValue, inner: array.innerSchema?.defaultValue }).toEqual({ outer: null, inner: "x" });
    });

    it("has no serializer from a serialized item", () => {
        const array = s.array(new SchemaSerialize<string, never>(serializer, s.string()));

        expect({ outer: array.valueSerializer, inner: array.innerSchema?.valueSerializer }).toEqual({ outer: null, inner: serializer });
    });

    it("has no deserializer from a deserialized item", () => {
        const array = s.array(new SchemaDeserialize<string, never>(deserializer, s.string()));

        expect({ outer: array.valueDeserializer, inner: array.innerSchema?.valueDeserializer }).toEqual({ outer: null, inner: deserializer });
    });

    it("has no stored name from an item with from()", () => {
        const array = s.array(s.string().from("stored_item"));

        expect({ outer: array.fromPropertyName, inner: array.innerSchema?.fromPropertyName }).toEqual({ outer: null, inner: "stored_item" });
    });

    it("has no tags from a tagged item", () => {
        const array = s.string().tag("t").array();

        expect({ outer: array.tags, inner: array.innerSchema?.tags }).toEqual({ outer: [], inner: ["t"] });
    });

    it("has no indexes from an indexed item", () => {
        const array = s.array(s.string().index("by_item"));

        expect({ outer: array.indexes, inner: array.innerSchema?.indexes }).toEqual({ outer: [], inner: ["by_item"] });
    });

    it("has no max length from a bounded string item", () => {
        const array = s.array(s.string({ maxLength: 8 }));

        expect({ outer: array.maxLength, inner: array.innerSchema?.maxLength }).toEqual({ outer: null, inner: 8 });
    });

    it("has no dimensions from a vector item", () => {
        const array = s.array(s.vector(3));

        expect({ outer: array.dimensions, inner: array.innerSchema?.dimensions }).toEqual({ outer: null, inner: 3 });
    });

    it("is typed as an array whatever its item is", () => {
        expect(s.array(new SchemaOptional<string, never>(s.string())).type).toBe(SchemaTypes.Array);
    });
});

describe("#120: the compiled array property", () => {
    it("is required when its item is optional", () => {
        expect(valueOf(s.array(new SchemaOptional<string, never>(s.string()))).isOptional).toBe(false);
    });

    it("is not nullable when its item is nullable", () => {
        expect(valueOf(s.array(new SchemaNullable<string, never>(s.string()))).isNullable).toBe(false);
    });

    it("is read from its own name when its item has from()", () => {
        expect(valueOf(s.array(s.string().from("stored_item"))).from).toBeNull();
    });

    it("is not a key when its item is a key", () => {
        const schema = s.define("arrayItemKeys", { id: s.string().key(), list: s.string().key().tag("t").array() }).compile();

        expect(schema.idProperties.map(property => property.name)).toEqual(["id"]);
    });
});

describe("#120: an array's own modifiers still apply", () => {
    it("an optional array is optional", () => {
        expect(valueOf(s.array(s.string()).optional()).isOptional).toBe(true);
    });

    it("a nullable array is nullable", () => {
        expect(valueOf(s.array(s.string()).nullable()).isNullable).toBe(true);
    });

    it("keeps its own tags and not the item's", () => {
        expect(s.array(s.string().tag("item")).tag("list").tags).toEqual(["list"]);
    });

    it("keeps its own stored name", () => {
        expect(valueOf(s.array(s.string().from("stored_item")).from("stored_list")).from).toBe("stored_list");
    });
});

describe("#120: an array with no item or a nested array", () => {
    it("starts with every default when it has no item schema", () => {
        const array = new SchemaArray<string, never>();

        expect({
            optional: array.isOptional,
            nullable: array.isNullable,
            key: array.isKey,
            tags: array.tags,
            literals: array.literals,
            inner: array.innerSchema,
        }).toEqual({ optional: false, nullable: false, key: false, tags: [], literals: [], inner: undefined });
    });

    it("keeps the inner array's item settings two levels down", () => {
        const array = s.array(s.array(s.string().tag("deep")));

        expect({ outer: array.tags, middle: array.innerSchema?.tags, item: array.innerSchema?.innerSchema?.tags }).toEqual({ outer: [], middle: [], item: ["deep"] });
    });
});

describe("#120: a sensitive item still hides the array", () => {
    it("marks the array sensitive when its item is", () => {
        expect(valueOf(s.array(s.string().sensitive())).isSensitive).toBe(true);
    });

    it("does not mark a plain array sensitive", () => {
        expect(valueOf(s.array(s.string())).isSensitive).toBe(false);
    });

    it("marks an array sensitive by its own modifier", () => {
        expect(valueOf(s.array(s.string()).sensitive()).isSensitive).toBe(true);
    });
});
