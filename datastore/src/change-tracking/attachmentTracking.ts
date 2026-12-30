import { HashType, IdType, InferCreateType, InferType } from "@routier/core/schema";
import { EntityChangeType } from "@routier/core/plugins";
import { ChangeTrackedEntity } from "../types";
import { pendingPaths, SentPaths } from "./editsDuringSave";
import { Attachment, TrackerState } from "./trackerState";

export function trackingOfEntity(entity: {}) {
    return (entity as unknown as ChangeTrackedEntity<{}>).__tracking__;
}

export function isEditedSince(entity: {}, sent: SentPaths) {
    const tracking = trackingOfEntity(entity);

    return tracking?.isDirty === true && pendingPaths(tracking.raw ?? entity, sent, tracking.changes).length > 0;
}

export function markPersisted(entity: {}) {
    const tracking = trackingOfEntity(entity);

    if (tracking == null) {
        return;
    }

    tracking.changes = {};
    tracking.original = {};
    tracking.isDirty = false;
}

export function trackingOf<T extends {}>(attachment: Attachment<T>) {
    if (attachment.tracking != null) {
        return attachment.tracking;
    }

    const tracking = (attachment.doc as unknown as ChangeTrackedEntity<{}>).__tracking__;

    if (tracking != null) {
        attachment.tracking = tracking;
    }

    return tracking;
}

export function attach<TEntity extends {}>(state: TrackerState<TEntity>, key: IdType, doc: InferType<TEntity>, changeType: EntityChangeType) {
    state.canonicalAttachments.set(key, {
        key,
        doc,
        changeType,
        tracking: (doc as unknown as ChangeTrackedEntity<{}>).__tracking__,
        snapshotHash: state.changeTrackingType === "diff"
            ? contentHash(state, doc)
            : undefined,
        snapshot: state.changeTrackingType === "diff"
            ? state.schema.clone(doc)
            : undefined,
    });
}

export function contentHash<TEntity extends {}>(state: TrackerState<TEntity>, doc: InferType<TEntity>) {
    return state.schema.hash(doc as unknown as InferCreateType<TEntity>, HashType.Object);
}

export function refreshSnapshot<TEntity extends {}>(state: TrackerState<TEntity>, attachment: Attachment<TEntity>) {
    if (attachment.snapshotHash != null) {
        attachment.snapshotHash = contentHash(state, attachment.doc);
    }

    if (attachment.snapshot != null) {
        attachment.snapshot = state.schema.clone(attachment.doc);
    }
}

export function isSnapshotDirty<TEntity extends {}>(state: TrackerState<TEntity>, attachment: Attachment<TEntity>) {
    return dirtySnapshotHash(state, attachment) !== undefined;
}

export function dirtySnapshotHash<TEntity extends {}>(state: TrackerState<TEntity>, attachment: Attachment<TEntity>) {
    if (attachment.snapshotHash == null) {
        return undefined;
    }

    const hash = contentHash(state, attachment.doc);

    return hash === attachment.snapshotHash ? undefined : hash;
}

export function markedSnapshotHash<TEntity extends {}>(state: TrackerState<TEntity>, attachment: Attachment<TEntity>, changeType: EntityChangeType) {
    return changeType === "markedDirty" && attachment.snapshotHash != null ? contentHash(state, attachment.doc) : undefined;
}

export function hasAttachmentsChanges<TEntity extends {}>(state: TrackerState<TEntity>) {

    let hasChanges = false;

    for (const canonicalAttachment of state.canonicalAttachments.values()) {

        const tracking = trackingOf(canonicalAttachment);

        if (tracking?.isDirty === true
            || canonicalAttachment.changeType !== "notModified"
            || isSnapshotDirty(state, canonicalAttachment)) {
            hasChanges = true;
            break
        }
    }

    return hasChanges;
}

export function resolveChangeType<TEntity extends {}>(entity: InferType<TEntity>): EntityChangeType {
    const changeTrackedDoc = entity as unknown as ChangeTrackedEntity<{}>;

    if (changeTrackedDoc.__tracking__?.isDirty === true) {
        return "propertiesChanged"
    }

    return "notModified";
}
