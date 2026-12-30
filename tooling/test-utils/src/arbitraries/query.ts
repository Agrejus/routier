import fc from "fast-check";

export type QueryRow = {
    id: string;
    group: string;
    score: number;
    rank: number | null;
    label: string;
};

export type Predicate<TRow> = {
    readonly source: string;
    readonly test: (row: TRow) => boolean;
};

type NumberOperand<TRow> = {
    readonly source: string;
    readonly read: (row: TRow) => number;
};

type NullableOperand<TRow> = {
    readonly source: string;
    readonly read: (row: TRow) => number | null;
};

type StringOperand<TRow> = {
    readonly source: string;
    readonly read: (row: TRow) => string;
};

export type OperandCatalog<TRow> = {
    readonly numbers: readonly NumberOperand<TRow>[];
    readonly nullables: readonly NullableOperand<TRow>[];
    readonly strings: readonly StringOperand<TRow>[];
};

export type SortField = "group" | "score" | "rank" | "label";

export type SortKey = {
    readonly field: SortField;
    readonly descending: boolean;
};

const GROUPS = ["a", "B", "c"] as const;
const LABELS = ["", "x", "Y", "xy", "Yx", "xyz", "x && y", "(Y", "q\"t", "it's"] as const;

const NUMBER_COMPARATORS = [">", ">=", "<", "<=", "===", "!=="] as const;
const STRING_CALLS = ["startsWith", "endsWith", "includes"] as const;

type NumberComparator = (typeof NUMBER_COMPARATORS)[number];
type StringCall = (typeof STRING_CALLS)[number];

const numberLiteral = fc.oneof(fc.integer({ min: -3, max: 3 }), fc.constantFrom(-1.5, 0.5, 2.5));
const stringLiteral = fc.constantFrom<string>(...GROUPS, ...LABELS);

export const withSource = <F extends (...args: never[]) => boolean | string | number | null>(fn: F, source: string): F =>
    Object.defineProperty(fn, "toString", { value: () => source });

const comparedNumbers = (comparator: NumberComparator, left: number, right: number): boolean => {
    switch (comparator) {
        case ">":
            return left > right;
        case ">=":
            return left >= right;
        case "<":
            return left < right;
        case "<=":
            return left <= right;
        case "===":
            return left === right;
        case "!==":
            return left !== right;
    }
};

const calledString = (call: StringCall, value: string, literal: string): boolean => {
    switch (call) {
        case "startsWith":
            return value.startsWith(literal);
        case "endsWith":
            return value.endsWith(literal);
        case "includes":
            return value.includes(literal);
    }
};

const numberLeaf = <TRow>(operands: readonly NumberOperand<TRow>[]): fc.Arbitrary<Predicate<TRow>> =>
    fc.tuple(fc.constantFrom(...operands), fc.constantFrom(...NUMBER_COMPARATORS), numberLiteral).map(([operand, comparator, literal]) => ({
        source: `${operand.source} ${comparator} ${literal}`,
        test: row => comparedNumbers(comparator, operand.read(row), literal),
    }));

const nullableLeaf = <TRow>(operands: readonly NullableOperand<TRow>[]): fc.Arbitrary<Predicate<TRow>> =>
    fc.tuple(fc.constantFrom(...operands), fc.boolean(), fc.option(fc.integer({ min: 0, max: 2 }), { nil: null })).map(([operand, equal, literal]) => ({
        source: `${operand.source} ${equal ? "===" : "!=="} ${literal}`,
        test: row => (operand.read(row) === literal) === equal,
    }));

const equalityLeaf = <TRow>(operands: readonly StringOperand<TRow>[]): fc.Arbitrary<Predicate<TRow>> =>
    fc.tuple(fc.constantFrom(...operands), fc.boolean(), stringLiteral).map(([operand, equal, literal]) => ({
        source: `${operand.source} ${equal ? "===" : "!=="} ${JSON.stringify(literal)}`,
        test: row => (operand.read(row) === literal) === equal,
    }));

const callLeaf = <TRow>(operands: readonly StringOperand<TRow>[]): fc.Arbitrary<Predicate<TRow>> =>
    fc.tuple(fc.constantFrom(...operands), fc.constantFrom(...STRING_CALLS), stringLiteral.filter(literal => literal.length > 0)).map(([operand, call, literal]) => ({
        source: `${operand.source}.${call}(${JSON.stringify(literal)})`,
        test: row => calledString(call, operand.read(row), literal),
    }));

const literalCallLeaf = <TRow>(operands: readonly StringOperand<TRow>[]): fc.Arbitrary<Predicate<TRow>> =>
    fc.tuple(fc.constantFrom(...operands), fc.constantFrom(...STRING_CALLS), stringLiteral).map(([operand, call, literal]) => ({
        source: `${JSON.stringify(literal)}.${call}(${operand.source})`,
        test: row => calledString(call, literal, operand.read(row)),
    }));

const membershipLeaf = <TRow>(operands: readonly StringOperand<TRow>[]): fc.Arbitrary<Predicate<TRow>> =>
    fc.tuple(fc.constantFrom(...operands), fc.uniqueArray(stringLiteral, { minLength: 1, maxLength: 3 })).map(([operand, values]) => ({
        source: `${JSON.stringify(values)}.includes(${operand.source})`,
        test: row => values.includes(operand.read(row)),
    }));

const leafArbitrary = <TRow>(catalog: OperandCatalog<TRow>): fc.Arbitrary<Predicate<TRow>> => fc.oneof(
    { arbitrary: numberLeaf(catalog.numbers), weight: 4 },
    { arbitrary: nullableLeaf(catalog.nullables), weight: 4 },
    { arbitrary: equalityLeaf(catalog.strings), weight: 4 },
    { arbitrary: callLeaf(catalog.strings), weight: 4 },
    { arbitrary: membershipLeaf(catalog.strings), weight: 4 },
    { arbitrary: literalCallLeaf(catalog.strings), weight: 1 },
);

const both = <TRow>(left: Predicate<TRow>, right: Predicate<TRow>): Predicate<TRow> => ({
    source: `(${left.source}) && (${right.source})`,
    test: row => left.test(row) && right.test(row),
});

const either = <TRow>(left: Predicate<TRow>, right: Predicate<TRow>): Predicate<TRow> => ({
    source: `(${left.source}) || (${right.source})`,
    test: row => left.test(row) || right.test(row),
});

export const not = <TRow>(operand: Predicate<TRow>): Predicate<TRow> => ({
    source: `!(${operand.source})`,
    test: row => operand.test(row) === false,
});

export const andTrue = <TRow>(operand: Predicate<TRow>): Predicate<TRow> => ({
    source: `(${operand.source}) && true`,
    test: operand.test,
});

export const conjoin = <TRow>(parts: readonly Predicate<TRow>[]): Predicate<TRow> => ({
    source: parts.map(part => `(${part.source})`).join(" && "),
    test: row => parts.every(part => part.test(row)),
});

const predicateArbitrary = <TRow>(catalog: OperandCatalog<TRow>): fc.Arbitrary<Predicate<TRow>> =>
    fc.letrec<{ node: Predicate<TRow> }>(tie => ({
        node: fc.oneof(
            { maxDepth: 3, depthSize: "small" },
            leafArbitrary(catalog),
            fc.tuple(tie("node"), tie("node")).map(([left, right]) => both(left, right)),
            fc.tuple(tie("node"), tie("node")).map(([left, right]) => either(left, right)),
            tie("node").map(operand => not(operand)),
        ),
    })).node;

export const conjunctsArbitrary = <TRow>(catalog: OperandCatalog<TRow>): fc.Arbitrary<Predicate<TRow>[]> =>
    fc.array(predicateArbitrary(catalog), { minLength: 2, maxLength: 4 });

export const QUERY_ROW_CATALOG: OperandCatalog<QueryRow> = {
    numbers: [{ source: "r.score", read: row => row.score }],
    nullables: [{ source: "r.rank", read: row => row.rank }],
    strings: [
        { source: "r.group", read: row => row.group },
        { source: "r.label", read: row => row.label },
    ],
};

export const queryPredicateArbitrary = predicateArbitrary(QUERY_ROW_CATALOG);

export const queryRowsArbitrary: fc.Arbitrary<QueryRow[]> = fc.uniqueArray(
    fc.record({
        id: fc.stringMatching(/^[a-zA-Z0-9]{1,4}$/),
        group: fc.constantFrom(...GROUPS),
        score: fc.oneof(fc.integer({ min: -2, max: 2 }), fc.constantFrom(-1.5, 0.5)),
        rank: fc.option(fc.integer({ min: 0, max: 2 }), { nil: null }),
        label: fc.constantFrom(...LABELS),
    }),
    { selector: row => row.id, maxLength: 12 },
);

export const sortKeysArbitrary: fc.Arbitrary<SortKey[]> = fc.uniqueArray(
    fc.record({
        field: fc.constantFrom<SortField>("group", "score", "rank", "label"),
        descending: fc.boolean(),
    }),
    { selector: key => key.field, minLength: 1, maxLength: 3 },
);

export const windowArbitrary = fc.record({
    skip: fc.nat({ max: 14 }),
    take: fc.integer({ min: 1, max: 14 }),
});

type Sortable = string | number | null;

const compareSortable = (left: Sortable, right: Sortable): number => {
    if (left === null) {
        return right === null ? 0 : -1;
    }

    if (right === null) {
        return 1;
    }

    if (left < right) {
        return -1;
    }

    return left > right ? 1 : 0;
};

export const compareRows = (keys: readonly SortKey[]) => (left: QueryRow, right: QueryRow): number => {
    for (const key of keys) {
        const result = compareSortable(left[key.field], right[key.field]);

        if (result !== 0) {
            return key.descending ? -result : result;
        }
    }

    return compareSortable(left.id, right.id);
};
