import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { Expression, OperatorExpression, parseFragment, parseSelector, toExpression, ValueExpression } from "@routier/core/expressions";
import { s } from "@routier/core/schema";
import { fuzzExpression } from "./expressionTarget";

type ExpressionsModule = typeof import("@routier/core/expressions");

jest.mock("@routier/core/expressions", () => {
    const real = jest.requireActual<ExpressionsModule>("@routier/core/expressions");

    return { ...real, parseFragment: jest.fn(real.parseFragment), toExpression: jest.fn(real.toExpression), parseSelector: jest.fn(real.parseSelector) };
});

const actual = jest.requireActual<ExpressionsModule>("@routier/core/expressions");

const mockedFragment = jest.mocked(parseFragment);
const mockedExpression = jest.mocked(toExpression);
const mockedSelector = jest.mocked(parseSelector);

const ENTRY_POINT_BYTES = [0, 1, 2, 3];

const inputFor = (source: string, entry: number): Buffer => Buffer.from([...Buffer.from(source, "utf8"), entry]);

const property = s.define("fuzz_oracle", { id: s.string().key(), rank: s.number() }).compile().properties[0];

class StrayExpression extends Expression {
    readonly type = "empty" as const;
}

const everyFilterEntry = (tree: Expression): void => {
    mockedFragment.mockReturnValue(tree);
    mockedExpression.mockReturnValue(tree);
};

afterEach(() => {
    mockedFragment.mockReset().mockImplementation(actual.parseFragment);
    mockedExpression.mockReset().mockImplementation(actual.toExpression);
    mockedSelector.mockReset().mockImplementation(actual.parseSelector);
});

describe("fuzzExpression", () => {

    it.each(ENTRY_POINT_BYTES)("reaches entry point %i from the trailing byte", (entry) => {
        fuzzExpression(inputFor("x => x.rank > 1", entry));

        expect([mockedFragment, mockedExpression, mockedSelector].map(mock => mock.mock.calls.length))
            .toEqual([entry === 0 ? 1 : 0, entry === 1 || entry === 2 ? 1 : 0, entry === 3 ? 1 : 0]);
    });

    it("passes the input text to the parser unchanged", () => {
        fuzzExpression(inputFor("x.rank >= 2", 0));

        expect(mockedFragment.mock.calls[0]?.[1]).toBe("x.rank >= 2");
    });

    it.each([0, 1, 2])("reports a parser that throws instead of answering not-parsable, from entry point %i", (entry) => {
        everyFilterEntry(Expression.EMPTY);
        mockedFragment.mockImplementation(() => {
            throw new RangeError("parser crashed");
        });
        mockedExpression.mockImplementation(() => {
            throw new RangeError("parser crashed");
        });

        expect(() => fuzzExpression(inputFor("x", entry))).toThrow("parser crashed");
    });

    it.each([0, 1, 2])("reports an operator node missing a side, from entry point %i", (entry) => {
        everyFilterEntry(new OperatorExpression({ operator: "&&", left: Expression.EMPTY }));

        expect(() => fuzzExpression(inputFor("x", entry))).toThrow("the parser built an incomplete operator node");
    });

    it("reports a node nested under a well-formed one", () => {
        everyFilterEntry(new OperatorExpression({ operator: "||", left: Expression.EMPTY, right: new StrayExpression() }));

        expect(() => fuzzExpression(inputFor("x", 0))).toThrow("the parser built a node of unknown type 'empty'");
    });

    it("accepts a well-formed tree of every leaf kind", () => {
        everyFilterEntry(new OperatorExpression({ operator: "&&", left: new ValueExpression({ value: 1 }), right: Expression.NOT_PARSABLE }));

        expect(() => fuzzExpression(inputFor("x", 0))).not.toThrow();
    });

    it.each([
        ["names a property it does not read", { property, reads: [], isDirectProperty: true }],
        ["reads one property without naming it", { property: null, reads: [property], isDirectProperty: false }],
    ])("reports a selector that %s", (_label, value) => {
        mockedSelector.mockReturnValueOnce({ kind: "value", value });

        expect(() => fuzzExpression(inputFor("x => x.rank", 3))).toThrow("parseSelector named a single property that disagrees with what the value reads");
    });

    it("checks every field of an object selector", () => {
        mockedSelector.mockReturnValueOnce({
            kind: "object",
            fields: [{ name: "a", property, reads: [property], isDirectProperty: true }, { name: "b", property: null, reads: [property], isDirectProperty: false }],
        });

        expect(() => fuzzExpression(inputFor("x => x.rank", 3))).toThrow("parseSelector named a single property");
    });
});
