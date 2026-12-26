import { InferCreateType, InferType } from "@routier/core/schema";
import { EntityChangeType, EntityUpdateInfo } from "@routier/core/plugins";
import { ChangeTrackedEntity } from "../types";
import { dirtySnapshotHash, markedSnapshotHash, trackingOf, trackingOfEntity } from "./attachmentTracking";
import { SentPaths, sentPathsOf } from "./editsDuringSave";
import { previousFromOriginals, restoreOriginals, serializeDelta, serializePrevious } from "./previousValues";
import { removedKeysOf } from "./removals";
import { isSending } from "./sendingAdditions";
import { Attachment, TrackerState } from "./trackerState";

export function getAttachmentsChanges<TEntity extends {}>(state: TrackerState<TEntity>): EntityUpdateInfo<TEntity>[] {
    const changes: EntityUpdateInfo<TEntity>[] = [];
    const removedKeys = removedKeysOf(state);

    for (const canonicalAttachment of state.canonicalAttachments.values()) {
        const tracking = trackingOf(canonicalAttachment);

        let changeType: EntityChangeType = "notModified";

        if (canonicalAttachment.changeType === "markedDirty") {
            changeType = "markedDirty"
        }

        if (tracking?.isDirty === true) {
            changeType = "propertiesChanged"
        }

        const dirtyHash = changeType === "notModified" ? dirtySnapshotHash(state, canonicalAttachment) : undefined;
        const snapshotDirty = dirtyHash !== undefined;
        const sentHash = dirtyHash ?? markedSnapshotHash(state, canonicalAttachment, changeType);

        if (snapshotDirty) {
            changeType = "propertiesChanged";
        }

        if (changeType === "notModified" || removedKeys?.has(canonicalAttachment.key) === true) {
            continue;
        }

        changes.push(attachmentChange(state, canonicalAttachment, tracking, changeType, snapshotDirty, sentHash));
    }

    dropImmutableDuplicates(state, changes);
    pushImmutableUpdates(state, changes);

    return changes
}

function attachmentChange<TEntity extends {}>(
    state: TrackerState<TEntity>,
    canonicalAttachment: Attachment<TEntity>,
    tracking: ChangeTrackedEntity<{}>["__tracking__"],
    changeType: EntityChangeType,
    snapshotDirty: boolean,
    sentHash: string | undefined
): EntityUpdateInfo<TEntity> {
    const rawDoc = (tracking?.raw ?? canonicalAttachment.doc) as InferType<TEntity>;
    const currentKey = state.schema.getId(rawDoc);

    if (currentKey !== canonicalAttachment.key) {
        throw new Error(
            `Cannot change the key of a tracked entity in ${state.schema.collectionName}: ${JSON.stringify(canonicalAttachment.key)} became ${JSON.stringify(currentKey)}. ` +
            `A key identifies the row, so remove the entity and add a new one instead.`
        );
    }

    const serializedEntity = state.schema.preprocess(rawDoc as InferCreateType<TEntity>);

    state.sentEdits.set(serializedEntity, {
        key: canonicalAttachment.key,
        paths: sentPathsOf(rawDoc, tracking?.changes ?? {}),
        snapshot: sentHash === undefined ? undefined : { hash: sentHash, entity: state.schema.preprocess(rawDoc as InferCreateType<TEntity>) },
        marks: canonicalAttachment.marks,
    });

    const delta = snapshotDirty || tracking == null
        ? ({} as InferType<TEntity>)
        : serializeDelta(state, serializedEntity, tracking.changes);

    const direct = snapshotDirty || tracking == null
        ? undefined
        : previousFromOriginals(state, tracking.original);

    if (direct !== undefined) {
        return { entity: serializedEntity, delta, changeType, previous: direct };
    }

    const restored = snapshotDirty
        ? undefined
        : restoreOriginals(state, rawDoc, tracking?.original);

    return {
        entity: serializedEntity,
        delta,
        changeType,
        previous: snapshotDirty
            ? serializePrevious(state, canonicalAttachment.snapshot, null)
            : restored != null
                ? serializePrevious(state, restored, tracking?.changes ?? null)
                : serializePrevious(state, canonicalAttachment.doc, null),
    };
}

function dropImmutableDuplicates<TEntity extends {}>(state: TrackerState<TEntity>, changes: EntityUpdateInfo<TEntity>[]) {
    if (state.immutable.size > 0 && changes.length > 0) {
        for (let i = changes.length - 1; i >= 0; i--) {
            if (state.immutable.has(state.schema.getId(changes[i].entity))) {
                changes.splice(i, 1);
            }
        }
    }
}

function pushImmutableUpdates<TEntity extends {}>(state: TrackerState<TEntity>, changes: EntityUpdateInfo<TEntity>[]) {
    for (const [key, update] of state.immutable.entries()) {
        const serializedEntity = state.schema.preprocess(update.current);
        state.sentImmutableUpdates.set(serializedEntity, { key, update, marks: state.canonicalAttachments.get(key)?.marks });
        changes.push({
            entity: serializedEntity,
            delta: serializeDelta(state, serializedEntity, update.patch),
            changeType: "propertiesChanged",
            previous: serializePrevious(state, update.original, update.patch),
        });
    }
}

export function prepareAdditions<TEntity extends {}>(state: TrackerState<TEntity>): InferCreateType<TEntity>[] {
    if (state.additions.size === 0) {
        return [];
    }

    const isInFlight = (entity: InferCreateType<TEntity>) => isSending(state.unsavedRows, entity);

    state.additions.reindex(isInFlight);

    const sent = state.additions.values().filter(entity => isInFlight(entity) === false);
    const paths = new Map<InferCreateType<TEntity>, SentPaths>();
    const serialized = new Map<InferCreateType<TEntity>, object>();
    const keepsSerialized = state.changeTrackingType === "diff";
    const result = sent.map(entity => {
        const tracking = trackingOfEntity(entity);
        const prepared = state.schema.preprocess(entity) as InferCreateType<TEntity>;

        if (tracking?.isDirty === true) {
            paths.set(entity, sentPathsOf(tracking.raw ?? entity, tracking.changes));
        }

        if (keepsSerialized) {
            serialized.set(entity, state.schema.preprocess(entity));
        }

        return prepared;
    });

    state.sentAdditions.set(result, { entities: sent, paths, serialized });

    return result;
}
