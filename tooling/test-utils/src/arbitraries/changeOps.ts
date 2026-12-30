import fc from "fast-check";

export type ModelRow = {
    readonly _id: string;
    readonly name: string;
    readonly category: string;
    readonly price: number;
};

export type FieldChange =
    | { readonly field: "name"; readonly value: string }
    | { readonly field: "category"; readonly value: string }
    | { readonly field: "price"; readonly value: number };

export type AddOp = { readonly kind: "add"; readonly row: ModelRow };

export type UpdateOp = { readonly kind: "update"; readonly pick: number; readonly change: FieldChange };

export type RemoveOp = { readonly kind: "remove"; readonly pick: number };

const MODEL_FIELDS = ["name", "category", "price"] as const;

export type ModelField = typeof MODEL_FIELDS[number];

export const MODEL_CATEGORIES = ["tools", "toys", "food"] as const;

export const MODEL_ID_COUNT = 6;

export const configuredRuns = (): number => fc.readConfigureGlobal().numRuns ?? 100;

export const runsAtLeast = (floor: number): number => Math.max(floor, configuredRuns());

const idArbitrary = fc.integer({ min: 0, max: MODEL_ID_COUNT - 1 }).map(index => `row-${index}`);

const nameArbitrary = fc.string({ maxLength: 6 });

export const categoryArbitrary = fc.constantFrom(...MODEL_CATEGORIES);

export const priceArbitrary = fc.integer({ min: -100, max: 100 });

const modelRowArbitrary: fc.Arbitrary<ModelRow> = fc.record({
    _id: idArbitrary,
    name: nameArbitrary,
    category: categoryArbitrary,
    price: priceArbitrary,
});

export const seedRowsArbitrary: fc.Arbitrary<ModelRow[]> = fc.uniqueArray(modelRowArbitrary, {
    selector: row => row._id,
    maxLength: MODEL_ID_COUNT,
});

const fieldChangeArbitrary: fc.Arbitrary<FieldChange> = fc.oneof(
    nameArbitrary.map((value): FieldChange => ({ field: "name", value })),
    categoryArbitrary.map((value): FieldChange => ({ field: "category", value })),
    priceArbitrary.map((value): FieldChange => ({ field: "price", value })),
);

export const addOpArbitrary: fc.Arbitrary<AddOp> = modelRowArbitrary.map(row => ({ kind: "add", row }));

export const updateOpArbitrary: fc.Arbitrary<UpdateOp> = fc
    .record({ pick: fc.nat(), change: fieldChangeArbitrary })
    .map(({ pick, change }) => ({ kind: "update", pick, change }));

export const removeOpArbitrary: fc.Arbitrary<RemoveOp> = fc.nat().map(pick => ({ kind: "remove", pick }));

export const required = <T>(value: T | undefined, description: string): T => {
    if (value === undefined) {
        throw new Error(`Missing ${description}; the command's check should have prevented this run`);
    }

    return value;
};

export const pickCandidate = <T>(candidates: readonly T[], pick: number): T =>
    required(candidates[pick % Math.max(candidates.length, 1)], `a candidate among ${candidates.length}`);

type FieldPatch = { readonly name: string } | { readonly category: string } | { readonly price: number };

export const fieldPatch = (change: FieldChange): FieldPatch => {
    switch (change.field) {
        case "name":
            return { name: change.value };
        case "category":
            return { category: change.value };
        case "price":
            return { price: change.value };
    }
};

export const applyFieldChange = (row: ModelRow, change: FieldChange): ModelRow => ({ ...row, ...fieldPatch(change) });

export const assignFieldChange = (entity: { name: string; category: string; price: number }, change: FieldChange): void => {
    Object.assign(entity, fieldPatch(change));
};

export const changedFields = (from: ModelRow, to: ModelRow): ModelField[] => MODEL_FIELDS.filter(field => from[field] !== to[field]);

export const sortedRows = (rows: Iterable<ModelRow>): ModelRow[] =>
    [...rows].sort((left, right) => (left._id < right._id ? -1 : left._id > right._id ? 1 : 0));

export const describeChange = (change: FieldChange): string => `${change.field}=${JSON.stringify(change.value)}`;
