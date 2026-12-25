export type UnsavedRow<TRow> = {
    current: TRow;
    state: "pending" | "saved" | "discarded";
    sending: TRow | undefined;
};

export const partitionSent = <T>(items: readonly T[], sent: readonly T[]) => {
    const sentItems = new Set(sent);
    const settled: T[] = [];
    const remaining: T[] = [];

    for (const item of items) {
        if (sentItems.has(item)) {
            settled.push(item);
        } else {
            remaining.push(item);
        }
    }

    return { settled, remaining };
};

export const settleUnsavedRows = <TRow>(slots: readonly UnsavedRow<TRow>[], kept: ReadonlySet<TRow>): UnsavedRow<TRow>[] => {
    const stillPending: UnsavedRow<TRow>[] = [];

    for (const slot of slots) {
        if (slot.state !== "pending") {
            continue;
        }

        if (kept.has(slot.sending ?? slot.current)) {
            stillPending.push(slot);
        } else {
            slot.state = "discarded";
        }
    }

    return stillPending;
};
