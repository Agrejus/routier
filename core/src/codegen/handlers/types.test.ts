import { describe, expect, it } from "@jest/globals";
import { CodeBuilder } from "../blocks";
import { PropertyInfo, s } from "../../schema";
import { NotApplicableHandler, PropertyInfoHandler, type IHandler } from "./types";

class ForwardingHandler extends PropertyInfoHandler { }

class ThrowingHandler implements IHandler {
    setNext(handler: IHandler): IHandler {
        return handler;
    }

    handle(): CodeBuilder | null {
        throw new Error("next failed");
    }
}

const property = () => new PropertyInfo(s.string(), "title");

const withoutProperty = <T extends object>(value: T, key: keyof T): T => {
    const copy = { ...value };
    Reflect.deleteProperty(copy, key);
    return copy;
};

describe("NotApplicableHandler", () => {
    it("returns the handler it is given as the next link", () => {
        const next = new NotApplicableHandler();

        expect(new NotApplicableHandler().setNext(next)).toBe(next);
    });
});

describe("PropertyInfoHandler", () => {
    it("returns null when it has no next link", () => {
        expect(new ForwardingHandler().handle(property(), new CodeBuilder())).toBeNull();
    });

    it("returns what the next link returns", () => {
        const handler = new ForwardingHandler();
        const builder = new CodeBuilder();
        handler.setNext(new NotApplicableHandler());

        expect(handler.handle(property(), builder)).toBe(builder);
    });

    it("names the property when the next link throws", () => {
        const handler = new ForwardingHandler();
        handler.setNext(new ThrowingHandler());

        expect(() => handler.handle(property(), new CodeBuilder())).toThrow("Error: next failed; Inner Error: Error handling property: title");
    });
});

describe("merge copies", () => {
    const schema = s.define("mergeCopies", {
        id: s.string().key(),
        inner: s.object({ when: s.date() }),
        stamped: s.date().default(() => new Date(0)),
        plain: s.date(),
    }).compile();
    const entity = () => ({ id: "1", inner: { when: new Date(1) }, stamped: new Date(2), plain: new Date(3) });

    it("leaves the destination's nested value when the source has no parent object", () => {
        const destination = entity();

        schema.merge(destination, withoutProperty(entity(), "inner"));

        expect(destination.inner.when).toEqual(new Date(1));
    });

    it("keeps the destination's instance of a defaulted value the source holds an equal copy of", () => {
        const destination = entity();
        const kept = destination.stamped;

        schema.merge(destination, entity());

        expect(destination.stamped).toBe(kept);
    });

    it("replaces the destination's instance of a plain value with the source's", () => {
        const destination = entity();
        const source = entity();

        schema.merge(destination, source);

        expect(destination.plain).toBe(source.plain);
    });
});
