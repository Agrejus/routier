import { ChangeTrackingType, CompiledSchema, IdType, InferCreateType, InferType, PropertyInfo, SchemaTypes } from "@routier/core/schema";
import { EntityChangeType } from "@routier/core/plugins";
import { TagCollection } from "@routier/core/collections";
import { SoftDeleteConfiguration } from "../collection-builder/softDelete";
import { ChangeTrackedEntity } from "../types";
import { KnownKeyAdditions } from "./additions/KnownKeyAdditions";
import { IAdditions } from "./additions/types";
import { UnknownKeyAdditions } from "./additions/UnknownKeyAdditions";
import { ImmutableUpdates, PendingUpdate } from "./ImmutableUpdates";
import { SentPaths } from "./editsDuringSave";
import { UnsavedRow } from "./settledChanges";

export const noSentPaths: SentPaths = new Map();

export type Attachment<TEntity extends {}> = {
    key: IdType;
    doc: InferType<TEntity>;
    changeType: EntityChangeType;
    tracking?: ChangeTrackedEntity<{}>["__tracking__"];
    snapshotHash?: string;
    snapshot?: InferType<TEntity>;
    marks?: number;
};

export type SentUpdate<TEntity extends {}> = {
    key: IdType;
    paths: SentPaths;
    snapshot: { hash: string; entity: InferType<TEntity> } | undefined;
    marks: number | undefined;
};

export type SentAdditions<TEntity extends {}> = {
    entities: readonly InferCreateType<TEntity>[];
    paths: ReadonlyMap<InferCreateType<TEntity>, SentPaths>;
    serialized: ReadonlyMap<InferCreateType<TEntity>, object>;
};

export type TrackerState<TEntity extends {}> = {
    changeTrackingType: ChangeTrackingType;
    removals: InferType<TEntity>[];
    readonly canonicalAttachments: Map<IdType, Attachment<TEntity>>;
    readonly schema: CompiledSchema<TEntity>;
    tagCollection: TagCollection | null;
    readonly additions: IAdditions<TEntity>;
    readonly immutable: ImmutableUpdates<TEntity>;
    readonly unsavedRows: WeakMap<object, UnsavedRow<InferCreateType<TEntity>>>;
    unsavedSlots: UnsavedRow<InferCreateType<TEntity>>[];
    readonly sentEdits: WeakMap<object, SentUpdate<TEntity>>;
    readonly sentAdditions: WeakMap<object, SentAdditions<TEntity>>;
    readonly sentRemovals: WeakMap<object, readonly InferType<TEntity>[]>;
    readonly sentImmutableUpdates: WeakMap<object, { key: IdType; update: PendingUpdate<TEntity>; marks: number | undefined }>;
    softDelete: SoftDeleteConfiguration<TEntity> | null;
    readonly rootProperties: PropertyInfo<TEntity>[];
    readonly rootsByName: Map<string, PropertyInfo<TEntity>>;
    readonly rootsByResolvedName: Map<string, PropertyInfo<TEntity>>;
    readonly mergeIsCompareGuarded: boolean;
};

const PLAIN_PRIMITIVE_TYPES = new Set<SchemaTypes>([SchemaTypes.String, SchemaTypes.Number, SchemaTypes.Boolean]);

function isPlainPrimitive(property: PropertyInfo<any>) {
    return PLAIN_PRIMITIVE_TYPES.has(property.type) && property.defaultValue == null && property.valueSerializer == null;
}

export function createTrackerState<TEntity extends {}>(schema: CompiledSchema<TEntity>): TrackerState<TEntity> {
    const rootProperties = schema.properties.filter(p => p.parent == null);

    return {
        changeTrackingType: "proxy",
        removals: [],
        canonicalAttachments: new Map<IdType, Attachment<TEntity>>(),
        schema,
        tagCollection: null,
        immutable: new ImmutableUpdates<TEntity>(schema),
        additions: schema.hasIdentityKeys === true ? new UnknownKeyAdditions<TEntity>(schema) : new KnownKeyAdditions<TEntity>(schema),
        unsavedRows: new WeakMap(),
        unsavedSlots: [],
        sentEdits: new WeakMap(),
        sentAdditions: new WeakMap(),
        sentRemovals: new WeakMap(),
        sentImmutableUpdates: new WeakMap(),
        softDelete: null,
        rootProperties,
        rootsByName: new Map(rootProperties.map(p => [p.name, p])),
        rootsByResolvedName: new Map(rootProperties.map(p => [p.getResolvedName(), p])),
        mergeIsCompareGuarded: schema.properties.every(isPlainPrimitive),
    };
}

export function resolveTagCollection<TEntity extends {}>(state: TrackerState<TEntity>) {
    if (state.tagCollection == null) {
        state.tagCollection = new TagCollection();
    }

    return state.tagCollection;
}
