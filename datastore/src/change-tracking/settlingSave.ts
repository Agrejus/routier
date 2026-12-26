import { IdType, InferCreateType, InferType } from "@routier/core/schema";
import { EntityUpdateInfo } from "@routier/core/plugins";
import { SchemaPersistChanges, SchemaPersistResult } from "@routier/core/collections";
import { assertIsNotNull } from "@routier/core";
import { ChangeTrackedEntity } from "../types";
import { attach, contentHash, isEditedSince, markPersisted, refreshSnapshot, trackingOf } from "./attachmentTracking";
import { changesSince } from "./ImmutableUpdates";
import { keepPendingEdits, pendingPaths, sameValue, valueAtKey, withCurrentRoots } from "./editsDuringSave";
import { detach } from "./resolveAttachments";
import { partitionSent, settleUnsavedRows } from "./settledChanges";
import { updatedWhileSending } from "./sendingAdditions";
import { Attachment, noSentPaths, SentAdditions, SentUpdate, TrackerState } from "./trackerState";

type MergeResult<TEntity extends {}> = {
    updates: InferType<TEntity>[],
    adds: InferType<TEntity>[],
    removals: InferType<TEntity>[],
};

export function mergeChanges<TEntity extends {}>(state: TrackerState<TEntity>, changes: SchemaPersistResult<TEntity>, sent: SchemaPersistChanges<TEntity>) {
    const { updates, adds } = changes;
    const sentAdditions = state.sentAdditions.get(sent.adds);
    const { settled: removals, remaining } = partitionSent(state.removals, state.sentRemovals.get(sent.removes) ?? []);
    const result: MergeResult<TEntity> = {
        updates: new Array(updates.length),
        adds: new Array(adds.length),
        removals,
    }
    const sentByKey = sentUpdatesByKey(state, sent.updates);

    for (let i = 0, length = updates.length; i < length; i++) {
        result.updates[i] = mergeUpdate(state, updates[i], sentByKey);
    }

    detach(state, removals);

    for (let i = 0, length = adds.length; i < length; i++) {
        mergeAdd(state, adds, i, sentAdditions, result);
    }

    settleRemovedAttachments(state, removals);
    state.removals = remaining;
    settleAdditions(state, sent.adds);
    settleImmutableUpdates(state, sent.updates);

    return result;
}

function mergeUpdate<TEntity extends {}>(state: TrackerState<TEntity>, update: InferType<TEntity>, sentByKey: ReadonlyMap<IdType, SentUpdate<TEntity>>) {
    const id = state.schema.getId(update);
    const found = state.canonicalAttachments.get(id);
    const foundDoc = found.doc;
    const deserializedUpdate = state.schema.deserialize(update);

    if (state.immutable.has(id)) {
        attach(state, id, deserializedUpdate as InferType<TEntity>, found.marks === sentByKey.get(id)?.marks ? "notModified" : "markedDirty");
        return state.schema.clone(deserializedUpdate as InferType<TEntity>);
    }

    const sentUpdate = sentByKey.get(id);
    const edited = sentUpdate?.snapshot == null ? [] : rootsEditedSince(state, foundDoc, sentUpdate.snapshot);

    const merged = edited.length === 0
        ? mergeTracked(state, found, deserializedUpdate, sentUpdate)
        : mergeKeepingSnapshotEdits(state, found, deserializedUpdate, edited);

    if (sentUpdate == null || found.marks === sentUpdate.marks) {
        found.changeType = "notModified";
    }

    return merged;
}

function mergeAdd<TEntity extends {}>(
    state: TrackerState<TEntity>,
    adds: SchemaPersistResult<TEntity>["adds"],
    i: number,
    sentAdditions: SentAdditions<TEntity> | undefined,
    result: MergeResult<TEntity>
) {
    const add = adds[i];

    const deserializedAdd = state.schema.deserialize(add);

    const found = state.additions.take(deserializedAdd);

    assertIsNotNull(found, () => {

        return `Cannot find internal addition, please check the following:

1. Entire document must be returned from the plugin for adds
2. Serialization/deserialization must be set at the schema level if the underlying datastore does not support certain types. Ex. a backend with no boolean type stores them as integers
3. If sending over HTTP, remember, undefined will be serialzied as null over the wire.  Please use .nullable().default(() => null) to replace optional properties

Canonical Documents: ${JSON.stringify([...state.canonicalAttachments.entries()], null, 2)}

Plugin Document: ${JSON.stringify(add, null, 2)}`
    });

    const id = state.schema.getId(add);
    const sentPaths = sentAdditions?.paths.get(found) ?? noSentPaths;
    const edited = isEditedSince(found, sentPaths);
    const slot = state.unsavedRows.get(found as object);
    const updated = updatedWhileSending(slot, found);
    const immutableEdits = updated === undefined ? {} : changesSince(found, updated);
    const sentEntity = sentAdditions?.serialized.get(found);
    const snapshotEdits = sentEntity === undefined ? [] : rootsChangedFrom(state, found as InferType<TEntity>, sentEntity);

    if (edited === false && snapshotEdits.length === 0) {
        state.schema.merge(found, deserializedAdd);
        markPersisted(found);
        result.adds[i] = state.schema.clone(found as InferType<TEntity>);
    }

    attach(state, id, found as InferType<TEntity>, "notModified");

    if (edited) {
        result.adds[i] = mergeTracked(state, state.canonicalAttachments.get(id), deserializedAdd, { key: id, paths: sentPaths, snapshot: undefined, marks: undefined });
    }

    if (snapshotEdits.length > 0) {
        result.adds[i] = mergeKeepingSnapshotEdits(state, state.canonicalAttachments.get(id), deserializedAdd, snapshotEdits);
    }

    if (slot != null) {
        slot.current = found;
        slot.state = "saved";
    }

    if (Object.keys(immutableEdits).length > 0) {
        state.immutable.update(found as InferType<TEntity>, immutableEdits, key => state.canonicalAttachments.get(key)?.doc);
    }
}

function settleImmutableUpdates<TEntity extends {}>(state: TrackerState<TEntity>, sentUpdates: readonly EntityUpdateInfo<TEntity>[]) {
    if (state.immutable.size === 0) {
        return;
    }

    for (const info of sentUpdates) {
        const record = state.sentImmutableUpdates.get(info.entity);

        if (record != null) {
            state.immutable.settle(record.key, record.update, id => state.canonicalAttachments.get(id)?.doc);
        }
    }
}

function settleAdditions<TEntity extends {}>(state: TrackerState<TEntity>, sentAdds: readonly InferCreateType<TEntity>[]) {
    const kept = state.additions.size === 0 ? [] : partitionSent(state.additions.values(), state.sentAdditions.get(sentAdds)?.entities ?? []).remaining;

    if (kept.length !== state.additions.size) {
        state.additions.clear();

        for (const entity of kept) {
            state.additions.set(entity);
        }
    }

    state.unsavedSlots = settleUnsavedRows(state.unsavedSlots, new Set(kept));
}

function sentUpdatesByKey<TEntity extends {}>(state: TrackerState<TEntity>, sent: readonly EntityUpdateInfo<TEntity>[]) {
    const byKey = new Map<IdType, SentUpdate<TEntity>>();

    for (const info of sent) {
        const record = state.sentEdits.get(info.entity) ?? sentImmutableEdit(state, info.entity);

        if (record != null) {
            byKey.set(record.key, record);
        }
    }

    return byKey;
}

function sentImmutableEdit<TEntity extends {}>(state: TrackerState<TEntity>, entity: object): SentUpdate<TEntity> | undefined {
    const record = state.sentImmutableUpdates.get(entity);

    return record == null ? undefined : { key: record.key, paths: noSentPaths, snapshot: undefined, marks: record.marks };
}

function mergeTracked<TEntity extends {}>(state: TrackerState<TEntity>, found: Attachment<TEntity>, update: InferType<TEntity>, sentUpdate: SentUpdate<TEntity> | undefined) {
    const tracking = trackingOf(found);
    const target = (tracking?.raw ?? found.doc) as InferType<TEntity>;
    const pending = sentUpdate == null || tracking == null ? [] : pendingPaths(target, sentUpdate.paths, tracking.changes);
    const merged = pending.length === 0
        ? mergePersisted(state, target, update)
        : mergeKeepingEdits(state, target, update, tracking, pending);

    refreshSnapshot(state, found);

    return merged;
}

function rootsEditedSince<TEntity extends {}>(state: TrackerState<TEntity>, doc: InferType<TEntity>, sent: { hash: string; entity: InferType<TEntity> }) {
    return contentHash(state, doc) === sent.hash ? [] : rootsChangedFrom(state, doc, sent.entity);
}

function rootsChangedFrom<TEntity extends {}>(state: TrackerState<TEntity>, doc: InferType<TEntity>, sentEntity: object) {
    const current = state.schema.preprocess(doc);

    return state.rootProperties
        .filter(property => sameValue(valueAtKey(current, property.getResolvedName()), valueAtKey(sentEntity, property.getResolvedName())) === false)
        .map(property => property.name);
}

function mergeKeepingSnapshotEdits<TEntity extends {}>(state: TrackerState<TEntity>, found: Attachment<TEntity>, update: InferType<TEntity>, edited: readonly string[]) {
    const current = state.schema.clone(found.doc);
    const persisted = state.schema.clone(found.doc);

    state.schema.merge(persisted, update);
    state.schema.merge(found.doc, withCurrentRoots(update, current, edited, root => state.rootsByName.has(root)));
    found.snapshotHash = contentHash(state, persisted);

    if (found.snapshot != null) {
        found.snapshot = state.schema.clone(persisted);
    }

    return state.schema.clone(persisted);
}

function mergePersisted<TEntity extends {}>(state: TrackerState<TEntity>, target: InferType<TEntity>, update: InferType<TEntity>) {
    state.schema.merge(target, update);
    const merged = state.schema.clone(target);
    markPersisted(target);

    return merged;
}

function mergeKeepingEdits<TEntity extends {}>(
    state: TrackerState<TEntity>,
    target: InferType<TEntity>,
    update: InferType<TEntity>,
    tracking: NonNullable<ChangeTrackedEntity<{}>["__tracking__"]>,
    pending: readonly string[]
) {
    const current = state.schema.clone(target);
    const persisted = state.schema.clone(target);

    state.schema.merge(persisted, update);
    state.schema.merge(target, withCurrentRoots(update, current, pending, root => state.rootsByName.has(root)));
    keepPendingEdits(tracking, target, persisted, pending);

    return state.schema.clone(persisted);
}

function settleRemovedAttachments<TEntity extends {}>(state: TrackerState<TEntity>, removals: readonly InferType<TEntity>[]) {
    for (const removed of removals) {
        const found = state.canonicalAttachments.get(state.schema.getId(removed));

        if (found != null) {
            markPersisted(found.doc);
            refreshSnapshot(state, found);
        }
    }
}
