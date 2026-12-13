import { describe, expect, it } from "@jest/globals";
import { s } from "../../schema";
import { UnknownRecord } from "../../utilities";
import { applyInnerOptions, distinctJoinKeys, JoinKeyReference, readJoinKey, semiJoinFilter } from "./join";
import { QueryOptionsCollection } from "./QueryOptionsCollection";

const coded = s.define("join_keys_coded", {
    id: s.string().key(),
    code: s.string().from("c"),
}).compile();

const codeKey: JoinKeyReference = { propertyName: "code", property: coded.getProperty("code") };
const misnamedIdKey: JoinKeyReference = { propertyName: "code", property: coded.getProperty("id") };

describe("readJoinKey", () => {

    it("reads through the property when the reference has one", () => {
        expect(readJoinKey({ id: "i1", code: "c1" }, misnamedIdKey)).toBe("i1");
    });
});

describe("distinctJoinKeys", () => {

    it.each<[string, UnknownRecord[], JoinKeyReference, { storageShape?: boolean } | undefined, string[]]>([
        ["entity rows by property name", [{ id: "1", code: "x", c: "stored" }], codeKey, undefined, ["x"]],
        ["storage rows by stored column name", [{ id: "1", code: "x", c: "stored" }], codeKey, { storageShape: true }, ["stored"]],
        ["storage rows by name when the reference has no property", [{ id: "1", code: "x", c: "stored" }], { propertyName: "code", property: null }, { storageShape: true }, ["x"]],
    ])("collects keys from %s", (_, rows, reference, options, expected) => {
        expect([...(distinctJoinKeys(rows, reference, 10, options) ?? [])]).toEqual(expected);
    });
});

describe("semiJoinFilter", () => {

    it("expresses the keys as an includes comparison on the property", () => {
        const { expression } = semiJoinFilter(codeKey, new Set(["a", "b"]));

        expect(expression).toMatchObject({
            type: "comparator",
            comparator: "includes",
            negated: false,
            strict: true,
            left: { type: "value", value: ["a", "b"] },
            right: { type: "property", property: coded.getProperty("code") },
        });
    });

    it("cannot express the keys without a property", () => {
        const { expression } = semiJoinFilter({ propertyName: "code", property: null }, new Set(["a"]));

        expect(expression.type).toBe("not-parsable");
    });

    it("reads the key through the property when the reference has one", () => {
        const options = new QueryOptionsCollection<UnknownRecord>();
        options.add("filter", semiJoinFilter(misnamedIdKey, new Set(["i1"])));

        expect(applyInnerOptions([{ id: "i1", code: "c1" }, { id: "i2", code: "i1" }], options)).toEqual([{ id: "i1", code: "c1" }]);
    });
});
