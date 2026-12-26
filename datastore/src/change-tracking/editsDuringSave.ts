import { ChangeTrackedEntity } from "../types";

type PathValue = string | number | boolean | bigint | symbol | object | null | undefined;

export type SentPaths = ReadonlyMap<string, PathValue>;

type Tracking = NonNullable<ChangeTrackedEntity<{}>["__tracking__"]>;

export const rootOf = (path: string) => {
    const dot = path.indexOf(".");

    return dot === -1 ? path : path.slice(0, dot);
};

export const valueAtKey = (root: object, key: string): PathValue => Reflect.get(root, key);

export const valueAtPath = (root: object, path: string): PathValue => {
    let cursor: PathValue = root;

    for (const segment of path.split(".")) {
        if (typeof cursor !== "object" || cursor === null) {
            return undefined;
        }

        cursor = Reflect.get(cursor, segment);
    }

    return cursor;
};

const timeOf = (value: object) => value instanceof Date ? value.getTime() : undefined;

export const sameValue = (left: PathValue, right: PathValue): boolean => {
    if (Object.is(left, right)) {
        return true;
    }

    if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
        return false;
    }

    if (left instanceof Date || right instanceof Date) {
        return timeOf(left) === timeOf(right);
    }

    if (Array.isArray(left) !== Array.isArray(right)) {
        return false;
    }

    const keys = Object.keys(left);

    return keys.length === Object.keys(right).length
        && keys.every(key => Object.hasOwn(right, key) && sameValue(Reflect.get(left, key), Reflect.get(right, key)));
};

export const sentPathsOf = (raw: object, changes: object): SentPaths =>
    new Map(Object.keys(changes).map(path => [path, valueAtPath(raw, path)]));

export const pendingPaths = (raw: object, sent: SentPaths, changes: object) => {
    const paths = new Set([...sent.keys(), ...Object.keys(changes)]);

    return [...paths].filter(path => sent.has(path) === false || Object.is(valueAtPath(raw, path), sent.get(path)) === false);
};

export const withCurrentRoots = <T extends object>(update: T, current: object, pending: readonly string[], isRoot: (name: string) => boolean): T => {
    const patched = { ...update };

    for (const path of pending) {
        const root = rootOf(path);

        if (isRoot(root)) {
            Reflect.set(patched, root, valueAtPath(current, root));
        }
    }

    return patched;
};

export const keepPendingEdits = (tracking: Tracking, merged: object, persisted: object, pending: readonly string[]) => {
    const changes: Record<string, PathValue> = {};
    const original: Record<string, PathValue> = {};

    for (const path of pending) {
        const now = valueAtPath(merged, path);
        const saved = valueAtPath(persisted, path);

        if (Object.is(now, saved) === false) {
            changes[path] = now;
            original[path] = saved;
        }
    }

    tracking.changes = changes;
    tracking.original = original;
    tracking.isDirty = Object.keys(changes).length > 0;
};
