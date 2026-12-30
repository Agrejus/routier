import fc from "fast-check";
import { categoryArbitrary, priceArbitrary } from "../arbitraries/changeOps";
import type { ModelRow } from "../arbitraries/changeOps";
import type { StoreModelDataStore, StoreModelEntity } from "./schema";

export type RowFilter =
    | { readonly kind: "category"; readonly category: string }
    | { readonly kind: "priceAbove"; readonly price: number }
    | { readonly kind: "categoryAndPriceAtMost"; readonly category: string; readonly price: number };

export const rowFilterArbitrary: fc.Arbitrary<RowFilter> = fc.oneof(
    categoryArbitrary.map((category): RowFilter => ({ kind: "category", category })),
    priceArbitrary.map((price): RowFilter => ({ kind: "priceAbove", price })),
    fc.record({ category: categoryArbitrary, price: priceArbitrary })
        .map(({ category, price }): RowFilter => ({ kind: "categoryAndPriceAtMost", category, price })),
);

export const matchesFilter = (row: ModelRow, filter: RowFilter): boolean => {
    switch (filter.kind) {
        case "category":
            return row.category === filter.category;
        case "priceAbove":
            return row.price > filter.price;
        case "categoryAndPriceAtMost":
            return row.category === filter.category && row.price <= filter.price;
    }
};

export const queryRows = (store: StoreModelDataStore, filter: RowFilter): Promise<StoreModelEntity[]> => {
    switch (filter.kind) {
        case "category":
            return store.rows.where(([x, p]) => x.category === p.category, { category: filter.category }).toArrayAsync();
        case "priceAbove":
            return store.rows.where(([x, p]) => x.price > p.price, { price: filter.price }).toArrayAsync();
        case "categoryAndPriceAtMost":
            return store.rows
                .where(([x, p]) => x.category === p.category && x.price <= p.price, { category: filter.category, price: filter.price })
                .toArrayAsync();
    }
};

export const describeFilter = (filter: RowFilter): string => JSON.stringify(filter);
