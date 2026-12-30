import { describe, expect, it } from "@jest/globals";
import { s } from "../../../schema";

const withoutProperty = <T extends object>(value: T, key: keyof T): T => {
    const copy = { ...value };
    Reflect.deleteProperty(copy, key);
    return copy;
};

describe("enriching a primitive identity", () => {
    it("adds no key for a root identity the entity does not have", () => {
        const schema = s.define("identityAbsent", { id: s.string().key().identity(), label: s.string().optional() }).compile();

        expect(Object.keys(schema.enrich({}, "diff"))).not.toContain("id");
    });

    it("reads a nested identity without throwing when its parent object is absent", () => {
        const schema = s.define("nestedIdentityParentAbsent", {
            id: s.string().key(),
            inner: s.object({ ref: s.string().identity(), label: s.string() }),
        }).compile();
        const sparse = withoutProperty({ id: "1", inner: { ref: "r", label: "l" } }, "inner");

        expect(() => schema.enrich(sparse, "diff")).not.toThrow();
    });
});
