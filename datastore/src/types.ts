import { DEFAULT_SEMI_JOIN_KEY_THRESHOLD } from "@routier/core/plugins";

/**
 * Store-wide settings. Every field is optional and has a default that suits an ordinary store.
 */
export type DataStoreOptions = {
    /**
     * How many distinct outer keys are still worth sending as an `IN (...)` prefilter when a join
     * reads its inner side. Default 500.
     *
     * Purely a cost knob. Below it, the inner read is narrowed to keys the outer side actually has;
     * above it, the inner side is read under its own scopes and the surplus is discarded by the
     * hash join. Both produce the same pairs — raise it if your inner collections are large and
     * your engine is happy with long parameter lists, lower it if they are not.
     */
    semiJoinKeyThreshold?: number;

    /**
     * Whether live queries must keep working across browser tabs, or across worker threads in
     * Node. Default `true`.
     *
     * Leave it alone unless saves are hot. Change notifications travel over a BroadcastChannel,
     * and a sender cannot see who is listening on the other side of one, so by default every
     * save preprocesses its changes and publishes them on the chance that a second tab is
     * listening. Set this to `false` when the process is the only one reading the database —
     * a server, a script, a single-tab app — and that work is skipped whenever nothing in this
     * process is subscribed. Worth roughly 10-18% of save time.
     *
     * Setting it to `false` while a second tab IS subscribed does not error. That tab simply
     * stops receiving updates.
     */
    crossTabSync?: boolean;
};

/** `DataStoreOptions` with every default filled in, which is what the internals actually read. */
export type ResolvedDataStoreOptions = Required<DataStoreOptions>;

export const resolveDataStoreOptions = (options?: DataStoreOptions): ResolvedDataStoreOptions => ({
    semiJoinKeyThreshold: options?.semiJoinKeyThreshold ?? DEFAULT_SEMI_JOIN_KEY_THRESHOLD,
    crossTabSync: options?.crossTabSync ?? true,
});

import { BulkPersistChanges, BulkPersistResult } from "@routier/core";
import { TrampolinePipeline } from "@routier/core/pipeline";
import { PartialResultType } from "@routier/core/results";
import { IdType, InferType } from "@routier/core/schema";
import { GenericFunction } from "@routier/core/types";
import { SaveLifecycle } from "./saveLifecycle";

export type QueryResult<T> = (value: T, error?: any) => void;
export type EntityMap<T extends {}, R> = GenericFunction<T, R>;
export type EntitySelector<T extends {}> = GenericFunction<InferType<T>, boolean>;
export type EntityParamsSelector<T extends {}, P> = (payload: [InferType<T>, P]) => boolean;

export type EntityCallbackMany<T extends {}> = (entities: InferType<T>[], error?: any) => void;
export type ChangeTrackedEntity<T extends {}> = T & {
    __tracking__?: {
        isDirty: boolean;
        changes: { [K in keyof T]: T[K] },
        original: { [K in keyof T]: T[K] },
        isPaused: boolean,
        raw?: T
    },
    __isProxy__: true
}

export type Enricher<T extends {}> = GenericFunction<T, void>;
export type IdGetter<T extends {}> = GenericFunction<T, IdType>;
export type DeepKeyOf<T> = T extends object ? {
    [Key in keyof T & (string | number)]: T[Key] extends object
    ? `${Key & string}` | `${Key & string}.${DeepKeyOf<T[Key]>}`
    : `${Key & string}`
}[keyof T & (string | number)] : never;

export type DeepValueType<T, P extends string> =
    P extends `${infer K}.${infer Rest}`
    ? K extends keyof T
    ? DeepValueType<T[K], Rest>
    : never
    : P extends keyof T
    ? T[P]
    : never;

export type NonOverlappingKeys<T, U> = Exclude<keyof T, keyof U>;

export type DeepNonOverlappingKeys<
    T,
    U,
    Path extends string = ""
> = {
    [K in keyof T]: K extends string | number | bigint | boolean // Restrict K to valid key types
    ? K extends keyof U
    ? T[K] extends Array<infer TItem> // Check if T[K] is an array
    ? U[K] extends Array<infer UItem> // Check if U[K] is also an array
    ? [TItem] extends [UItem] // Compare array item types
    ? [UItem] extends [TItem]
    ? never // Exclude if array item types match
    : `${Path}${K}`
    : `${Path}${K}`
    : `${Path}${K}` // Include if U[K] is not an array
    : T[K] extends Record<string, any> // If T[K] is an object
    ? U[K] extends Record<string, any> // If U[K] is also an object
    ? DeepNonOverlappingKeys<T[K], U[K], `${Path}${K}.`> extends never
    ? never // If no unique nested keys, exclude this key
    : `${Path}${K}` // Include this key if nested keys are unique
    : `${Path}${K}` // Include if U[K] is not an object
    : never // Exclude if T[K] exists in U and is not an object
    : `${Path}${K}` // Include full path if key does not exist in U
    : never; // Exclude invalid keys
}[keyof T];

export type DeepOptional<T> = {
    [K in keyof T]?: T[K] extends Record<string, any>
    ? T[K] extends Array<infer U> // Check if T[K] is an array
    ? Array<DeepOptional<U>> // Recursively make array elements optional
    : DeepOptional<T[K]> // Recursively make object properties optional
    : T[K]; // Keep non-object types as they are
};

export type DeepReadonly<T> = {
    readonly [K in keyof T]: T[K] extends Record<string, any>
    ? T[K] extends Array<infer U> // Check if T[K] is an array
    ? ReadonlyArray<DeepReadonly<U>> // Recursively make array elements readonly
    : DeepReadonly<T[K]> // Recursively make object properties readonly
    : T[K]; // Keep non-object types as they are
};

export type CollectionPipelines = {
    prepareChanges: TrampolinePipeline<PartialResultType<BulkPersistChanges>>;
    afterPersist: TrampolinePipeline<PartialResultType<{ changes: BulkPersistChanges, result: BulkPersistResult }>>;
    saves: SaveLifecycle;
}
