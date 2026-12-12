import { pickCandidate, required, sortedRows } from "../arbitraries/changeOps";
import type { ModelRow } from "../arbitraries/changeOps";
import { matchesFilter } from "./filters";
import type { RowFilter } from "./filters";

type PendingChange = { readonly kind: "add" | "update" | "remove"; readonly row: ModelRow };

export class StoreModel {
    readonly committed: Map<string, ModelRow>;
    readonly pending = new Map<string, PendingChange>();

    constructor(seed: readonly ModelRow[]) {
        this.committed = new Map(seed.map(row => [row._id, row]));
    }
}

const sortedIds = (ids: Iterable<string>): string[] => [...ids].sort();

export const localRow = (model: Readonly<StoreModel>, id: string): ModelRow | undefined =>
    model.pending.get(id)?.row ?? model.committed.get(id);

export const pickRow = (model: Readonly<StoreModel>, candidates: readonly string[], pick: number): ModelRow => {
    const id = pickCandidate(candidates, pick);

    return required(localRow(model, id), `row ${id}`);
};

export const canAdd = (model: Readonly<StoreModel>, id: string): boolean =>
    model.committed.has(id) === false && model.pending.has(id) === false;

export const updatableIds = (model: Readonly<StoreModel>): string[] =>
    sortedIds(new Set([...model.committed.keys(), ...model.pending.keys()]))
        .filter(id => model.pending.get(id)?.kind !== "remove");

export const removableIds = (model: Readonly<StoreModel>): string[] =>
    sortedIds([...model.committed.keys()].filter(id => model.pending.get(id)?.kind !== "remove"));

export const countPending = (model: Readonly<StoreModel>, kind: PendingChange["kind"]): number =>
    [...model.pending.values()].filter(change => change.kind === kind).length;

export const expectedQuery = (model: Readonly<StoreModel>, filter: RowFilter): ModelRow[] =>
    sortedRows([...model.committed.values()]
        .filter(row => matchesFilter(row, filter))
        .map(row => model.pending.get(row._id)?.row ?? row));

export const commitPending = (model: StoreModel): void => {
    for (const [id, change] of model.pending) {
        if (change.kind === "remove") {
            model.committed.delete(id);
        } else {
            model.committed.set(id, change.row);
        }
    }

    model.pending.clear();
};
