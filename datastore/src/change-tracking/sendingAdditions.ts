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

export const releaseSending = <TRow extends object>(rows: UnsavedRows<TRow>, sent: readonly TRow[], replace: (sent: TRow, current: TRow) => void) => {
    for (const entity of sent) {
        const slot = rows.get(entity);

        if (slot?.sending !== entity) {
            continue;
        }

        slot.sending = undefined;

        if (slot.state === "pending" && slot.current !== entity) {
            replace(entity, slot.current);
        }
    }
};

export const updatedWhileSending = <TRow extends object>(slot: UnsavedRow<TRow> | undefined, sent: TRow) =>
    slot != null && slot.current !== sent ? slot.current : undefined;
