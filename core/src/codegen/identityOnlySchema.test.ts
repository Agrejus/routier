import { describe, expect, it } from "@jest/globals";
import { s } from "../schema";

const schema = s.define("identity_only", { id: s.string().key().identity() }).compile();
const trackingTypes = ["diff", "proxy", "immutable"] as const;

describe("a schema whose only property is an identity key", () => {
    it.each(trackingTypes)("postprocesses an entity under %s tracking", trackingType => {
        expect({ ...schema.postprocess({ id: "a" }, trackingType) }).toEqual({ id: "a" });
    });

    it.each(trackingTypes)("enriches an entity under %s tracking", trackingType => {
        expect({ ...schema.enrich({ id: "a" }, trackingType) }).toEqual({ id: "a" });
    });

    it("leaves the identity absent when the entity has none", () => {
        expect(schema.postprocess({}, "diff")).toEqual({});
    });
});
