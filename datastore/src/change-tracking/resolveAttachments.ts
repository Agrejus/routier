import { IdType, InferCreateType, InferType, PropertyInfo } from "@routier/core/schema";
import { EntityChangeType } from "@routier/core/plugins";
import { GenericFunction } from "@routier/core/types";
import { attach, isSnapshotDirty, markPersisted, refreshSnapshot, resolveChangeType, trackingOf } from "./attachmentTracking";
import { clearRemovedValues } from "./clearRemovedValues";
import { restoreOriginals } from "./previousValues";
import { Attachment, resolveTagCollection, TrackerState } from "./trackerState";

type ResolveOptions = { merge?: boolean, adopt?: boolean };

function storedMatchesUneditedState<TEntity extends {}>(state: TrackerState<TEntity>, attachment: Attachment<TEntity>, stored: InferType<TEntity>) {
    const tracking = trackingOf(attachment);

    if (tracking?.isDirty !== true) {
        return false;
    }

    const unedited = restoreOriginals(state, attachment.doc, tracking.original);

    return unedited != null && state.schema.compare(unedited, stored);
}

export function resolve<TEntity extends {}>(state: TrackerState<TEntity>, entity: InferType<TEntity>, tag: unknown | null, options?: ResolveOptions) {

    const key = state.schema.getId(entity);
    const existing = state.canonicalAttachments.get(key);

    if (existing != null) {
        return resolveExisting(state, key, existing, entity, tag, options);
    }

    const changeType = resolveChangeType(entity);
    attach(state, key, entity, changeType);

    if (tag != null) {
        const tagCollection = resolveTagCollection(state);
        tagCollection.set(entity, tag);
    }

    return entity;
}

function resolveExisting<TEntity extends {}>(
    state: TrackerState<TEntity>,
    key: IdType,
    existing: Attachment<TEntity>,
    entity: InferType<TEntity>,
    tag: unknown | null,
    options: ResolveOptions | undefined
) {
    if (options?.adopt === true && existing.doc !== entity) {
        attach(state, key, entity, existing.changeType);

        if (tag != null) {
            const tagCollection = resolveTagCollection(state);
            tagCollection.set(entity, tag);
        }

        return entity;
    }

    if (options?.merge === true) {
        if (isSnapshotDirty(state, existing) || storedMatchesUneditedState(state, existing, entity)) {
            if (tag != null) {
                resolveTagCollection(state).set(existing, tag);
            }

            return existing.doc;
        }

        mergeRead(state, existing, entity);
    }

    if (tag != null) {
        const tagCollection = resolveTagCollection(state);
        tagCollection.set(existing, tag);
    }

    return existing.doc
}

function mergeRead<TEntity extends {}>(state: TrackerState<TEntity>, existing: Attachment<TEntity>, entity: InferType<TEntity>) {
    const unchanged = state.mergeIsCompareGuarded
        && state.schema.compare((existing.tracking?.raw ?? existing.doc) as InferType<TEntity>, entity);

    if (unchanged === false) {
        state.schema.merge(existing.doc, entity);
    }

    const wasClean = trackingOf(existing)?.isDirty !== true;

    clearRemovedValues(existing.doc as Record<string, unknown>, entity as Record<string, unknown>, state.schema.properties as PropertyInfo<{}>[]);

    if (wasClean) {
        markPersisted(existing.doc);
    }

    refreshSnapshot(state, existing);
}

export function resolveMany<TEntity extends {}>(state: TrackerState<TEntity>, entities: InferType<TEntity>[], tag: unknown | null, options?: ResolveOptions) {
    const result: InferType<TEntity>[] = new Array(entities.length);

    for (let i = 0, length = entities.length; i < length; i++) {
        result[i] = resolve(state, entities[i], tag, options);
    }

    return result;
}

export function getAttached<TEntity extends {}>(state: TrackerState<TEntity>, entity: InferType<TEntity>) {
    const key = state.schema.getId(entity);

    const found = state.canonicalAttachments.get(key);

    if (found == null) {
        return undefined;
    }

    if (found.changeType === "notModified") {
        const resolvedChangeType = resolveChangeType(found.doc) === "propertiesChanged" || isSnapshotDirty(state, found)
            ? "propertiesChanged"
            : "notModified";

        return {
            doc: found.doc,
            changeType: resolvedChangeType as EntityChangeType
        }
    }

    return found;
}

export function findAttached<TEntity extends {}>(state: TrackerState<TEntity>, selector: GenericFunction<InferType<TEntity>, boolean>) {
    for (const canonicalAttachment of state.canonicalAttachments.values()) {
        const document = canonicalAttachment.doc;
        if (selector(document)) {
            return document;
        }
    }

    return undefined;
}

export function filterAttached<TEntity extends {}>(state: TrackerState<TEntity>, selector: GenericFunction<InferType<TEntity>, boolean>) {
    const result: InferType<TEntity>[] = [];
    for (const canonicalAttachment of state.canonicalAttachments.values()) {
        const document = canonicalAttachment.doc;
        if (selector(document) === false) {
            continue;
        }

        result.push(document);
    }

    return result;
}

export function markDirty<TEntity extends {}>(state: TrackerState<TEntity>, entities: InferType<TEntity>[]) {
    for (let i = 0, length = entities.length; i < length; ++i) {
        const entity = entities[i];
        const key = state.schema.getId(entity);
        const existing = state.canonicalAttachments.get(key);

        existing.changeType = "markedDirty";
        existing.marks = (existing.marks ?? 0) + 1;
    }
}

export function replaceAttachment<TEntity extends {}>(state: TrackerState<TEntity>, existingEntity: InferType<TEntity> | InferCreateType<TEntity>, newEntity: InferType<TEntity> | InferCreateType<TEntity>) {
    for (const [key, canonicalAttachment] of state.canonicalAttachments) {

        if (canonicalAttachment.doc === existingEntity) {
            attach(state, key, newEntity as InferType<TEntity>, canonicalAttachment.changeType);
            return;
        }
    }
}

export function detach<TEntity extends {}>(state: TrackerState<TEntity>, entities: InferType<TEntity>[]): InferType<TEntity>[] {
    const result: InferType<TEntity>[] = [];

    for (let i = 0, length = entities.length; i < length; i++) {
        const entity = entities[i];
        const id = state.schema.getId(entity);

        const found = state.canonicalAttachments.get(id);

        if (found === undefined) {
            continue;
        }

        state.canonicalAttachments.delete(id);
        result.push(found.doc);
    }

    return result;
}
