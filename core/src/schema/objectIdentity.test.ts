import { describe, expect, it } from "@jest/globals";
import { s } from ".";
import { assertNoObjectIdentity } from "./utils/objectIdentity";

describe("an object marked as an identity", () => {
    it("offers no identity() on an object", () => {
        expect(Reflect.get(s.object({ name: s.string() }), "identity")).toBeUndefined();
    });

    it("refuses an object identity reached through from() at compile", () => {
        const define = () => s.define("objectIdentityFrom", {
            id: s.string().key(),
            owner: s.object({ name: s.string() }).from("person").identity(),
        }).compile();

        expect(define).toThrow("identity() is declared on 'owner', which is an object. An identity must be a string or number property.  Collection Name: objectIdentityFrom");
    });

    it("refuses an object identity nested inside another object", () => {
        const define = () => s.define("objectIdentityNested", {
            id: s.string().key(),
            outer: s.object({ inner: s.object({ name: s.string() }).from("source").identity() }),
        }).compile();

        expect(define).toThrow("identity() is declared on 'outer.inner', which is an object. An identity must be a string or number property.  Collection Name: objectIdentityNested");
    });

    it("refuses an empty object marked as an identity", () => {
        const define = () => s.define("objectIdentityEmpty", {
            id: s.string().key(),
            owner: s.object({}).from("person").identity(),
        }).compile();

        expect(define).toThrow("identity() is declared on 'owner', which is an object.");
    });

    it("compiles an object beside a primitive identity key", () => {
        const schema = s.define("objectBesideIdentity", {
            id: s.string().key().identity(),
            owner: s.object({ name: s.string() }),
        }).compile();

        expect(schema.enrich({ id: "1", owner: { name: "n" } }, "diff")).toMatchObject({ id: "1", owner: { name: "n" } });
    });

    it("compiles an object renamed with from() and not marked as an identity", () => {
        const define = () => s.define("objectFromOnly", {
            id: s.string().key(),
            owner: s.object({ name: s.string() }).from("person"),
        }).compile();

        expect(define).not.toThrow();
    });

    it("accepts an empty property list", () => {
        expect(() => assertNoObjectIdentity([], "empty")).not.toThrow();
    });
});
