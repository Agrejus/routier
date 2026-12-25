import { describe, expect, it } from "@jest/globals";
import { s } from "./builder";

const owners = s.define("foreignKeyOwners", { id: s.string().key(), code: s.number() }).compile();

const ownerId = owners.getProperty("id");
const ownerCode = owners.getProperty("code");

const valueOf = <V extends {}>(value: V) => {
    const property = s.define("foreignKeyModifiers", { id: s.string().key(), value }).compile().properties.find(candidate => candidate.name === "value");

    if (property == null) {
        throw new Error("value is missing");
    }

    return property;
};

const trackedValueOf = () => {
    const property = s.define("foreignKeyTracked", { id: s.string().key(), source: s.string() })
        .modify(x => ({ value: x.computed(entity => entity.source).tracked().foreignKey(owners, "id").tag("t") }))
        .compile()
        .properties.find(candidate => candidate.name === "value");

    if (property == null) {
        throw new Error("value is missing");
    }

    return property;
};

describe("#107: a foreign key survives every modifier added after it", () => {
    it.each([
        ["no modifier", () => valueOf(s.string().foreignKey(owners, "id"))],
        ["identity", () => valueOf(s.string().foreignKey(owners, "id").identity())],
        ["default", () => valueOf(s.string().foreignKey(owners, "id").default("x"))],
        ["from", () => valueOf(s.string().foreignKey(owners, "id").from("stored"))],
        ["tag", () => valueOf(s.string().foreignKey(owners, "id").tag("t"))],
        ["from then default", () => valueOf(s.string().foreignKey(owners, "id").from("stored").default("x"))],
        ["tag then from", () => valueOf(s.string().foreignKey(owners, "id").tag("t").from("stored"))],
        ["tag then default", () => valueOf(s.string().foreignKey(owners, "id").tag("t").default("x"))],
        ["tracked computed", trackedValueOf],
    ])("%s", (_label, read) => {
        expect(read().foreignKeyDefinition).toEqual({ schema: owners, property: ownerId });
    });

    it.each([
        ["identity", () => valueOf(s.number().foreignKey(owners, "code").identity())],
        ["default", () => valueOf(s.number().foreignKey(owners, "code").default(1))],
        ["from", () => valueOf(s.number().foreignKey(owners, "code").from("stored"))],
        ["tag", () => valueOf(s.number().foreignKey(owners, "code").tag("t"))],
    ])("number with %s", (_label, read) => {
        expect(read().foreignKeyDefinition).toEqual({ schema: owners, property: ownerCode });
    });

    it("keeps the modifier added after the foreign key", () => {
        const property = valueOf(s.string().foreignKey(owners, "id").default("x").from("stored"));

        expect(property.defaultValue).toBe("x");
        expect(property.from).toBe("stored");
    });

    it.each([
        ["string", () => valueOf(s.string().tag("t"))],
        ["number", () => valueOf(s.number().default(1))],
        ["optional string", () => valueOf(s.string().optional())],
    ])("has no foreign key on a plain %s", (_label, read) => {
        expect(read().foreignKeyDefinition).toBeNull();
    });
});

describe("#107: an array never takes its items' foreign key", () => {
    it.each([
        ["plain", () => s.array(s.string().foreignKey(owners, "id"))],
        ["optional", () => s.array(s.string().foreignKey(owners, "id")).optional()],
        ["nullable", () => s.array(s.string().foreignKey(owners, "id")).nullable()],
        ["from tag", () => s.string().foreignKey(owners, "id").tag("t").array()],
    ])("%s array", (_label, build) => {
        const property = valueOf(build());

        expect(property.foreignKeyDefinition).toBeNull();
    });

    it("keeps the foreign key on the array's item schema", () => {
        expect(s.array(s.string().foreignKey(owners, "id")).innerSchema?.foreignKeyDefinition).toEqual({ schema: owners, property: ownerId });
    });
});
