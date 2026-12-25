import { InferType } from "@routier/core/schema";
import { CallbackResult, Result } from "@routier/core/results";
import { trackingOf } from "./attachmentTracking";
import { restoreOriginals } from "./previousValues";
import { resolveTagCollection, TrackerState } from "./trackerState";
import { updateImmutable } from "./unsavedRows";

function persistedStateOf<TEntity extends {}>(state: TrackerState<TEntity>, entity: InferType<TEntity>) {
    const attachment = state.canonicalAttachments.get(state.schema.getId(entity));

    if (attachment == null) {
        return entity;
    }

    const tracking = trackingOf(attachment);
    const restored = tracking?.isDirty === true ? restoreOriginals(state, attachment.doc, tracking.original) : undefined;

    return restored ?? attachment.snapshot ?? attachment.doc;
}

export function removedKeysOf<TEntity extends {}>(state: TrackerState<TEntity>) {
    return state.removals.length === 0 ? undefined : new Set(state.removals.map(entity => state.schema.getId(entity)));
}

export function prepareRemovals<TEntity extends {}>(state: TrackerState<TEntity>): InferType<TEntity>[] {
    const entities: InferType<TEntity>[] = new Array(state.removals.length);
    for (let i = 0, length = state.removals.length; i < length; i++) {
        entities[i] = state.schema.prepare(persistedStateOf(state, state.removals[i]));
    }

    state.sentRemovals.set(entities, state.removals.slice());

    return entities;
}

function stampAsDeleted<TEntity extends {}>(state: TrackerState<TEntity>, entities: InferType<TEntity>[]) {
    const { propertyName, stamp } = state.softDelete!;

    for (let i = 0, length = entities.length; i < length; i++) {
        const entity = entities[i];

        if (state.changeTrackingType === "immutable") {
            updateImmutable(state, entity, { [propertyName]: stamp() });
            continue;
        }

        (entity as Record<string, unknown>)[propertyName] = stamp();
    }
}

export function remove<TEntity extends {}>(state: TrackerState<TEntity>, entities: InferType<TEntity>[], tag: unknown | null, done: CallbackResult<InferType<TEntity>[]>) {
    try {
        if (state.softDelete != null) {
            stampAsDeleted(state, entities);

            if (tag != null) {
                resolveTagCollection(state).setMany(entities, tag);
            }

            done(Result.success(entities));
            return;
        }

        const removals = state.removals;
        const length = entities.length;

        for (let i = 0; i < length; i++) {
            removals.push(entities[i]);
        }

        for (let i = 0; i < length; i++) {
            state.immutable.forget(state.schema.getId(entities[i]));
        }

        if (tag != null) {
            const tagCollection = resolveTagCollection(state);
            tagCollection.setMany(entities, tag);
        }

        done(Result.success(entities));
    } catch (error) {
        done(Result.error(error));
    }
}
