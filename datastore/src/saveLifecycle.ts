import { BulkPersistChanges } from "@routier/core/collections";

export type SaveListener = {
    sending(changes: BulkPersistChanges): void;
    settled(changes: BulkPersistChanges): void;
};

export class SaveLifecycle {
    private readonly listeners: SaveListener[] = [];

    listen(listener: SaveListener) {
        this.listeners.push(listener);
    }

    sending(changes: BulkPersistChanges) {
        for (const listener of this.listeners) {
            listener.sending(changes);
        }
    }

    settled(changes: BulkPersistChanges) {
        for (const listener of this.listeners) {
            listener.settled(changes);
        }
    }
}
