import { FuzzedDataProvider } from "@jazzer.js/core/dist/FuzzedDataProvider";
import {
    CallExpression,
    ComparatorExpression,
    EmptyExpression,
    evaluate,
    Expression,
    NotParsableExpression,
    OperatorExpression,
    parseFragment,
    ParsedSelector,
    parseSelector,
    PropertyExpression,
    toExpression,
    ValueExpression,
} from "@routier/core/expressions";
import { s } from "@routier/core/schema";

const schema = s.define("fuzz_rows", {
    id: s.string().key(),
    name: s.string(),
    rank: s.number(),
    active: s.boolean(),
    born: s.date(),
    tags: s.array(s.string()),
    address: s.object({ city: s.string(), zip: s.number().nullable() }),
    note: s.string().optional(),
}).compile();

const ROWS = [
    { id: "1", name: "Ada", rank: 3, active: true, born: new Date(0), tags: ["a", "b"], address: { city: "Oslo", zip: 150 }, note: "x" },
    { id: "2", name: "", rank: -1.5, active: false, born: new Date(1e12), tags: [], address: { city: "", zip: null } },
];

const PARAMS = { min: 1, name: "Ada", list: [1, 2], flag: true };

const withSource = (source: string) => Object.assign(() => true, { toString: () => source });

const operandsOf = (node: Expression): Expression[] => {
    if (node instanceof OperatorExpression || node instanceof ComparatorExpression) {
        if (node.left == null || node.right == null) {
            throw new Error(`the parser built an incomplete ${node.type} node`);
        }

        return [node.left, node.right];
    }

    if (node instanceof CallExpression) {
        return [node.expression, ...node.arguments];
    }

    if (node instanceof PropertyExpression || node instanceof ValueExpression || node instanceof EmptyExpression || node instanceof NotParsableExpression) {
        return [];
    }

    throw new Error(`the parser built a node of unknown type '${node.type}'`);
};

const assertWellFormed = (root: Expression): void => {
    const pending = [root];

    for (let node = pending.pop(); node != null; node = pending.pop()) {
        pending.push(...operandsOf(node));
    }

    for (const row of ROWS) {
        evaluate(root, row);
    }
};

const assertSelector = (selector: ParsedSelector): void => {
    const values = selector.kind === "value" ? [selector.value] : selector.kind === "object" ? selector.fields : [];

    for (const value of values) {
        if (value.property !== (value.reads.length === 1 ? value.reads[0] : null)) {
            throw new Error("parseSelector named a single property that disagrees with what the value reads");
        }
    }
};

const ENTRY_POINTS: readonly ((source: string) => void)[] = [
    source => assertWellFormed(parseFragment(schema, source, "x")),
    source => assertWellFormed(toExpression(schema, withSource(source))),
    source => assertWellFormed(toExpression(schema, withSource(source), PARAMS)),
    source => assertSelector(parseSelector(schema, withSource(source))),
];

export const fuzzExpression = (data: Buffer): void => {
    const provider = new FuzzedDataProvider(data);
    const parse = provider.pickValue([...ENTRY_POINTS]);

    parse(provider.consumeRemainingAsString());
};
