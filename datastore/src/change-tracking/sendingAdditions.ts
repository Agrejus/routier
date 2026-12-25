import { UnsavedRow } from "./settledChanges";

type UnsavedRows<TRow> = Pick<WeakMap<object, UnsavedRow<TRow>>, "get">;

export const isSending = <TRow extends object>(rows: UnsavedRows<TRow>, entity: TRow) => rows.get(entity)?.sending === entity;

export const markSending = <TRow extends object>(rows: UnsavedRows<TRow>, sent: readonly TRow[]) => {
    for (const entity of sent) {
        const slot = rows.get(entity);

        if (slot?.state === "pending") {
            slot.sending = entity;
        }
    }
};

export const releaseSending = <TRow extends object>(rows: UnsavedRows<TRow>, sent: readonly TRow[]) => {
    for (const entity of sent) {
        const slot = rows.get(entity);

        if (slot?.sending === entity) {
            slot.sending = undefined;
        }
    }
};
