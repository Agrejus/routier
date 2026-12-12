import { expect } from "@jest/globals";
import fc from "fast-check";
import {
    addOpArbitrary,
    applyFieldChange,
    describeChange,
    removeOpArbitrary,
    sortedRows,
    updateOpArbitrary,
} from "../arbitraries/changeOps";
import type { AddOp, RemoveOp, UpdateOp } from "../arbitraries/changeOps";
import { describeFilter, rowFilterArbitrary } from "./filters";
import type { RowFilter } from "./filters";
import { canAdd, commitPending, countPending, expectedQuery, pickRow, removableIds, updatableIds } from "./model";
import type { StoreModel } from "./model";
import type { StoreSystem } from "./system";

type StoreCommand = fc.AsyncCommand<StoreModel, StoreSystem>;

const expectStoredMatches = async (model: StoreModel, system: StoreSystem): Promise<void> => {
    expect(sortedRows(await system.stored())).toEqual(sortedRows(model.committed.values()));
};

class AddCommand implements StoreCommand {
    constructor(private readonly op: AddOp) { }

    check(model: Readonly<StoreModel>): boolean {
        return canAdd(model, this.op.row._id);
    }

    async run(model: StoreModel, system: StoreSystem): Promise<void> {
        await system.add(this.op.row);
        model.pending.set(this.op.row._id, { kind: "add", row: this.op.row });
        await expectStoredMatches(model, system);
    }

    toString(): string {
        return `add(${JSON.stringify(this.op.row)})`;
    }
}

class UpdateCommand implements StoreCommand {
    constructor(private readonly op: UpdateOp) { }

    check(model: Readonly<StoreModel>): boolean {
        return updatableIds(model).length > 0;
    }

    async run(model: StoreModel, system: StoreSystem): Promise<void> {
        const row = pickRow(model, updatableIds(model), this.op.pick);

        await system.update(row._id, this.op.change);
        model.pending.set(row._id, {
            kind: model.pending.get(row._id)?.kind === "add" ? "add" : "update",
            row: applyFieldChange(row, this.op.change),
        });
        await expectStoredMatches(model, system);
    }

    toString(): string {
        return `update(#${this.op.pick}, ${describeChange(this.op.change)})`;
    }
}

class RemoveCommand implements StoreCommand {
    constructor(private readonly op: RemoveOp) { }

    check(model: Readonly<StoreModel>): boolean {
        return removableIds(model).length > 0;
    }

    async run(model: StoreModel, system: StoreSystem): Promise<void> {
        const row = pickRow(model, removableIds(model), this.op.pick);

        await system.remove(row._id);
        model.pending.set(row._id, { kind: "remove", row });
        await expectStoredMatches(model, system);
    }

    toString(): string {
        return `remove(#${this.op.pick})`;
    }
}

class QueryCommand implements StoreCommand {
    constructor(private readonly filter: RowFilter) { }

    check(): boolean {
        return true;
    }

    async run(model: StoreModel, system: StoreSystem): Promise<void> {
        expect(sortedRows(await system.query(this.filter))).toEqual(expectedQuery(model, this.filter));
        await expectStoredMatches(model, system);
    }

    toString(): string {
        return `query(${describeFilter(this.filter)})`;
    }
}

class SaveCommand implements StoreCommand {
    check(): boolean {
        return true;
    }

    async run(model: StoreModel, system: StoreSystem): Promise<void> {
        const expected = { adds: countPending(model, "add"), removes: countPending(model, "remove") };

        expect(await system.save()).toEqual(expected);
        commitPending(model);
        await expectStoredMatches(model, system);
    }

    toString(): string {
        return "save()";
    }
}

class ReopenCommand implements StoreCommand {
    check(): boolean {
        return true;
    }

    async run(model: StoreModel, system: StoreSystem): Promise<void> {
        system.reopen();
        model.pending.clear();
        await expectStoredMatches(model, system);
    }

    toString(): string {
        return "reopen()";
    }
}

export const storeCommandArbitraries: fc.Arbitrary<StoreCommand>[] = [
    addOpArbitrary.map(op => new AddCommand(op)),
    updateOpArbitrary.map(op => new UpdateCommand(op)),
    removeOpArbitrary.map(op => new RemoveCommand(op)),
    rowFilterArbitrary.map(filter => new QueryCommand(filter)),
    fc.constant(new SaveCommand()),
    fc.constant(new ReopenCommand()),
];
