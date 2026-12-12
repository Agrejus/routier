import fc from "fast-check";
import { Script, createContext } from "node:vm";

export type FilterLiteral = string | number | boolean | null;

export type FilterComparator =
    | "===" | "!==" | "==" | "!="
    | ">" | ">=" | "<" | "<="
    | "startsWith" | "endsWith" | "includes";

export type FilterField = {
    readonly path: string;
    readonly comparators: readonly FilterComparator[];
    readonly values: fc.Arbitrary<FilterLiteral>;
};

type FilterLeaf = {
    readonly kind: "leaf";
    readonly path: string;
    readonly comparator: FilterComparator;
    readonly value: FilterLiteral;
    readonly negated: boolean;
    readonly flipped: boolean;
};

type FilterBranch = {
    readonly kind: "branch";
    readonly operator: "&&" | "||";
    readonly left: FilterNode;
    readonly right: FilterNode;
};

export type FilterNode = FilterLeaf | FilterBranch;

const METHOD_COMPARATORS: ReadonlySet<FilterComparator> = new Set(["startsWith", "endsWith", "includes"]);

const isMethodComparator = (comparator: FilterComparator): boolean => METHOD_COMPARATORS.has(comparator);

const leafFor = (field: FilterField): fc.Arbitrary<FilterNode> =>
    fc.record({
        comparator: fc.constantFrom(...field.comparators),
        value: field.values,
        negated: fc.boolean(),
        flipped: fc.boolean(),
    }).map(({ comparator, value, negated, flipped }): FilterLeaf => ({
        kind: "leaf",
        path: field.path,
        comparator,
        value,
        negated,
        flipped: flipped && isMethodComparator(comparator) === false,
    }));

export const filterTree = (fields: readonly FilterField[]): fc.Arbitrary<FilterNode> => {
    const leaf = fc.oneof(...fields.map(leafFor));

    return fc.letrec<{ node: FilterNode }>(tie => ({
        node: fc.oneof(
            { maxDepth: 3, depthSize: "small" },
            leaf,
            fc.record({
                operator: fc.constantFrom<"&&" | "||">("&&", "||"),
                left: tie("node"),
                right: tie("node"),
            }).map(({ operator, left, right }): FilterBranch => ({ kind: "branch", operator, left, right })),
        ),
    })).node;
};

const renderLiteral = (value: FilterLiteral): string => {
    if (typeof value === "string") {
        return JSON.stringify(value);
    }

    return Object.is(value, -0) ? "-0" : String(value);
};

const renderComparison = (leaf: FilterLeaf, root: string): string => {
    const property = `${root}.${leaf.path}`;
    const literal = renderLiteral(leaf.value);

    if (isMethodComparator(leaf.comparator)) {
        return `${property}.${leaf.comparator}(${literal})`;
    }

    return leaf.flipped ? `${literal} ${leaf.comparator} ${property}` : `${property} ${leaf.comparator} ${literal}`;
};

export const renderFilter = (node: FilterNode, root: string): string => {
    if (node.kind === "branch") {
        return `(${renderFilter(node.left, root)}) ${node.operator} (${renderFilter(node.right, root)})`;
    }

    const comparison = renderComparison(node, root);

    return node.negated ? `!(${comparison})` : comparison;
};

export const filterSource = (fields: readonly FilterField[]): fc.Arbitrary<string> =>
    filterTree(fields).map(node => renderFilter(node, "r"));

export const compileFilter = <T extends object>(body: string): ((row: T) => boolean) => {
    const source = `(r) => ${body}`;
    const sandbox: { row: T | null; result: boolean } = { row: null, result: false };
    const context = createContext(sandbox);
    const script = new Script(`result = Boolean((${source})(row));`);

    const run = (row: T): boolean => {
        sandbox.row = row;
        script.runInContext(context);

        return sandbox.result;
    };

    return Object.assign(run, { toString: () => source });
};
