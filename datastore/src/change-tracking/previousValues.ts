import { InferCreateType, InferType } from "@routier/core/schema";
import { rootOf } from "./editsDuringSave";
import { TrackerState } from "./trackerState";

export function previousFromOriginals<TEntity extends {}>(state: TrackerState<TEntity>, originals: Record<string, any>) {
    if (state.mergeIsCompareGuarded === false) {
        return undefined;
    }

    let previous: Record<string, unknown> | undefined;

    for (const key in originals) {
        const property = state.rootsByName.get(key);

        if (property == null || property.isKey === true || property.isIdentity === true) {
            return undefined;
        }

        previous ??= {};
        previous[property.getResolvedName()] = originals[key];
    }

    return previous as InferType<TEntity> | undefined;
}

export function restoreOriginals<TEntity extends {}>(state: TrackerState<TEntity>, doc: InferType<TEntity>, originals: Record<string, any> | undefined) {

    if (originals == null) {
        return undefined;
    }

    const paths = Object.keys(originals);

    if (paths.length === 0) {
        return undefined;
    }

    const restored = state.schema.clone(doc) as Record<string, any>;

    for (let p = 0, pathCount = paths.length; p < pathCount; p++) {
        const path = paths[p];
        const segments = path.split(".");
        let cursor: Record<string, any> | undefined = restored;

        for (let i = 0; i < segments.length - 1 && cursor != null; i++) {
            const next = cursor[segments[i]];
            cursor = next != null && typeof next === "object" ? next : undefined;
        }

        if (cursor == null) {
            continue;
        }

        cursor[segments[segments.length - 1]] = originals[path];
    }

    return restored as InferType<TEntity>;
}

export function serializePrevious<TEntity extends {}>(state: TrackerState<TEntity>, previousEntity: InferType<TEntity> | undefined, patch: Record<string, any> | null) {

    if (previousEntity == null) {
        return undefined;
    }

    const serialized = state.schema.preprocess(previousEntity as InferCreateType<TEntity>);

    if (patch != null) {
        return serializeDelta(state, serialized, patch);
    }

    const previous: Record<string, unknown> = {};

    const rootProperties = state.rootProperties;

    for (let i = 0, length = rootProperties.length; i < length; i++) {
        const column = rootProperties[i].getResolvedName();
        previous[column] = (serialized as Record<string, unknown>)[column];
    }

    return previous as any;
}

export function serializeDelta<TEntity extends {}>(state: TrackerState<TEntity>, serializedEntity: Record<string, unknown>, patch: Record<string, any>) {
    const delta: Record<string, unknown> = {};

    const keys = Object.keys(patch);

    for (let i = 0, length = keys.length; i < length; i++) {
        const rootKey = rootOf(keys[i]);
        const property = state.rootsByName.get(rootKey) ?? state.rootsByResolvedName.get(rootKey);

        if (property == null) {
            continue;
        }

        const column = property.getResolvedName();
        delta[column] = serializedEntity[column];
    }

    return delta as any;
}
