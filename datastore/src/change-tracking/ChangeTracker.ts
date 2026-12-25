import { ChangeTrackingType, CompiledSchema, HashType, IdType, InferCreateType, InferType, PropertyInfo, SchemaTypes } from "@routier/core/schema";
import { SoftDeleteConfiguration } from "../collection-builder/softDelete";
import { ChangeTrackedEntity } from "../types";
import { KnownKeyAdditions } from "./additions/KnownKeyAdditions";
import { IAdditions } from "./additions/types";
import { UnknownKeyAdditions } from "./additions/UnknownKeyAdditions";
import { EntityChangeType, EntityUpdateInfo } from "@routier/core/plugins";
import { SchemaPersistChanges, SchemaPersistResult, TagCollection } from "@routier/core/collections";
import { GenericFunction } from "@routier/core/types";
import { CallbackResult, Result } from "@routier/core/results";
import { assertIsNotNull } from "@routier/core";
import { applyPatch, changesSince, ImmutableUpdates, PendingUpdate, UpdateRecipe } from "./ImmutableUpdates";
import { clearRemovedValues } from "./clearRemovedValues";
import { keepPendingEdits, pendingPaths, rootOf, sameValue, SentPaths, sentPathsOf, valueAtKey, withCurrentRoots } from "./editsDuringSave";
import { partitionSent, settleUnsavedRows, UnsavedRow } from "./settledChanges";
import { isSending, markSending, releaseSending, updatedWhileSending } from "./sendingAdditions";
import { copyOfTags, settleSentTags } from "./sentTags";

const noSentPaths: SentPaths = new Map();

function trackingOfEntity(entity: {}) {
    return (entity as unknown as ChangeTrackedEntity<{}>).__tracking__;
}

function isEditedSince(entity: {}, sent: SentPaths) {
    const tracking = trackingOfEntity(entity);

    return tracking?.isDirty === true && pendingPaths(tracking.raw ?? entity, sent, tracking.changes).length > 0;
}

function markPersisted(entity: {}) {
    const tracking = trackingOfEntity(entity);

    if (tracking == null) {
        return;
    }

    tracking.changes = {};
    tracking.original = {};
    tracking.isDirty = false;
}

/**
 * A canonically attached entity, plus a direct handle on its tracking state.
 *
 * `tracking` is a cache of `doc.__tracking__`, and it exists purely for speed. Every save
 * scans every attachment to find the dirty ones, and `doc` is a Proxy — so reading
 * `doc.__tracking__` invokes the proxy's `get` trap once per attached entity, per scan.
 * Measured over 100k attachments: 186ns per entity through the proxy versus 17ns through
 * a direct reference, which is the floor for iterating the Map at all. In other words the
 * trap was the entire cost — 18.6ms of a save that had nothing to do.
 *
 * Correctness does not depend on the cache being populated: `trackingOf` falls back to the
 * proxy read when it is absent, which is exactly the old behaviour. It depends only on the
 * cache never being *stale*, which is why `attach` is the single place an attachment is
 * created.
 */
type Attachment<TEntity extends {}> = {
    key: IdType;
    doc: InferType<TEntity>;
    changeType: EntityChangeType;
    /** `doc.__tracking__` at attach time. Absent for entities tracked without a proxy. */
    tracking?: ChangeTrackedEntity<{}>["__tracking__"];
    /**
     * Content hash of `doc` at attach / last persist — present only on diff-tracked
     * collections, where it IS the change detection: the caller's reference is the
     * canonical instance and mutations land on it directly, so "dirty" means the current
     * hash no longer matches this baseline. Keys and identities are excluded by
     * `HashType.Object`, which is exactly right — they cannot change.
     */
    snapshotHash?: string;
    /**
     * The entity as it was at attach / last persist, for diff-tracked collections that were
     * asked for previous values.
     *
     * `snapshotHash` says THAT the entity changed; it cannot say what it held. Only a copy can,
     * and only diff mode needs one — proxy keeps originals in `__tracking__.original` and
     * immutable keeps `PendingUpdate.original`, both for free.
     *
     * This is what diff tracking pays for `previous` being standard: one clone per attached
     * entity, held for as long as it is attached. Proxy and immutable pay nothing here.
     */
    snapshot?: InferType<TEntity>;
    marks?: number;
};

type SentUpdate<TEntity extends {}> = {
    key: IdType;
    paths: SentPaths;
    snapshot: { hash: string; entity: InferType<TEntity> } | undefined;
    marks: number | undefined;
};

type SentAdditions<TEntity extends {}> = {
    entities: readonly InferCreateType<TEntity>[];
    paths: ReadonlyMap<InferCreateType<TEntity>, SentPaths>;
    serialized: ReadonlyMap<InferCreateType<TEntity>, object>;
};

const PLAIN_PRIMITIVE_TYPES = new Set<SchemaTypes>([SchemaTypes.String, SchemaTypes.Number, SchemaTypes.Boolean]);

function isPlainPrimitive(property: PropertyInfo<any>) {
    return PLAIN_PRIMITIVE_TYPES.has(property.type) && property.defaultValue == null && property.valueSerializer == null;
}

export class ChangeTracker<TEntity extends {}> {

    /**
     * The owning collection's tracking mode, set by CollectionBase at construction. The
     * tracker needs it in exactly one place: `attach`, which snapshots a content hash for
     * diff-tracked entities so saves can detect mutations made through plain references.
     */
    changeTrackingType: ChangeTrackingType = "proxy";
    protected removals: InferType<TEntity>[] = [];
    protected canonicalAttachments: Map<IdType, Attachment<TEntity>> = new Map<IdType, Attachment<TEntity>>();
    protected schema: CompiledSchema<TEntity>;
    protected _tagCollection: TagCollection | null = null;
    protected additions: IAdditions<TEntity>
    /**
     * Pending immutable updates. SPIKE — runs alongside proxy tracking, see
     * ImmutableUpdates.ts. A row present here is authoritative for its own pending state:
     * `getAttachmentsChanges` skips the proxy scan for it so one change cannot be reported
     * twice.
     */
    readonly immutable: ImmutableUpdates<TEntity>

    /**
     * Every generation of an added-but-unsaved row, mapped to the slot holding its current
     * value.
     *
     * An unsaved row cannot be resolved the way `update()` resolves a saved one. That path
     * reads the id and looks the row up, and an identity-keyed row has no id until the
     * database assigns one — which is why updating one used to throw. There is also nothing
     * else stable to key on: `UnknownKeyAdditions` keys pending adds by content hash, so the
     * first patch moves the key.
     *
     * The object reference is the only stable handle, so it is the key. Each `update()`
     * registers the value it returns against the SAME slot, which is what keeps a stale
     * reference working here as well: generation 1 and generation 7 both resolve to the row.
     * A WeakMap so an abandoned generation is collectable — a long chain of updates before a
     * save would otherwise pin every intermediate value for the life of the collection.
     *
     * The slot outlives the save deliberately. Once the row is persisted it flips to
     * `"saved"` and later updates route to the ordinary id-based path — but they route there
     * through `slot.current`, which is the generation that actually received the assigned
     * identity. Without that hop a reference taken before the save could never be resolved
     * again, because it has no id and never will.
     */
    private readonly unsavedRows = new WeakMap<object, UnsavedRow<InferCreateType<TEntity>>>();
    /**
     * The slots created since the last save, so they can be invalidated when their pending
     * additions are dropped. A WeakMap cannot be enumerated, and a stale slot is not merely
     * useless: patching one would put its row back into `additions` and insert a row the
     * caller had every reason to think was gone.
     */
    private unsavedSlots: UnsavedRow<InferCreateType<TEntity>>[] = [];

    private readonly sentEdits = new WeakMap<object, SentUpdate<TEntity>>();
    private readonly sentAdditions = new WeakMap<object, SentAdditions<TEntity>>();
    private readonly sentRemovals = new WeakMap<object, readonly InferType<TEntity>[]>();
    private readonly sentImmutableUpdates = new WeakMap<object, { key: IdType; update: PendingUpdate<TEntity>; marks: number | undefined }>();

    /**
     * Set when the collection was declared with `.softDelete()`. Null means a removal really
     * removes.
     */
    private softDelete: SoftDeleteConfiguration<TEntity> | null = null;

    /**
     * The schema's root (non-nested) properties, and lookups into them by both names.
     *
     * Serialization asks for these on every changed entity of every save, and the schema is
     * fixed for the tracker's lifetime, so they are computed once here instead of rebuilt and
     * linearly searched per call.
     *
     * TWO maps, not one merged map: `serializeDelta` resolves a key by `name` across ALL roots
     * FIRST and only then by `getResolvedName()`. One combined map loses that precedence — a
     * property whose resolved name collides with another property's `name` would resolve to the
     * wrong property.
     */
    private readonly rootProperties: PropertyInfo<TEntity>[];
    private readonly rootsByName: Map<string, PropertyInfo<TEntity>>;
    private readonly rootsByResolvedName: Map<string, PropertyInfo<TEntity>>;
    private readonly mergeIsCompareGuarded: boolean;

    constructor(
        schema: CompiledSchema<TEntity>,
    ) {
        this.schema = schema;
        this.immutable = new ImmutableUpdates<TEntity>(schema);
        this.rootProperties = schema.properties.filter(p => p.parent == null);
        this.rootsByName = new Map(this.rootProperties.map(p => [p.name, p]));
        this.rootsByResolvedName = new Map(this.rootProperties.map(p => [p.getResolvedName(), p]));
        this.mergeIsCompareGuarded = schema.properties.every(isPlainPrimitive);

        if (schema.hasIdentityKeys === true) {
            this.additions = new UnknownKeyAdditions<TEntity>(this.schema);
        } else {
            this.additions = new KnownKeyAdditions<TEntity>(this.schema);
        }
    }

    tags = {
        get: () => this.resolveTagCollection(),
        destroy: () => { this._tagCollection = null; },
        sendable: () => copyOfTags(this.resolveTagCollection()),
        settle: (sent: TagCollection) => settleSentTags(this._tagCollection, sent),
    }

    /**
     * The single place a canonical attachment is created.
     *
     * Funnelling every write through here is what makes the `tracking` cache safe: there
     * is exactly one expression computing it from `doc`, so the pair cannot drift apart.
     * Adding a `canonicalAttachments.set` elsewhere would reintroduce that risk.
     */
    private attach(key: IdType, doc: InferType<TEntity>, changeType: EntityChangeType) {
        this.canonicalAttachments.set(key, {
            key,
            doc,
            changeType,
            tracking: (doc as unknown as ChangeTrackedEntity<{}>).__tracking__,
            // Diff tracking baselines the entity's content at attach time; everything
            // else about the identity map is shared with the other modes.
            snapshotHash: this.changeTrackingType === "diff"
                ? this.contentHash(doc)
                : undefined,
            snapshot: this.changeTrackingType === "diff"
                ? this.schema.clone(doc)
                : undefined,
        });
    }

    /** Content hash of an attached entity — the diff-tracking baseline currency. */
    private contentHash(doc: InferType<TEntity>) {
        return this.schema.hash(doc as unknown as InferCreateType<TEntity>, HashType.Object);
    }

    /** Re-baselines a diff-tracked attachment after its current state has been persisted. */
    private refreshSnapshot(attachment: Attachment<TEntity>) {
        if (attachment.snapshotHash != null) {
            attachment.snapshotHash = this.contentHash(attachment.doc);
        }

        // Re-taken alongside the hash, or the next save would report the state before LAST
        // save as "previous" and a search index would try to delete rows that are already gone.
        if (attachment.snapshot != null) {
            attachment.snapshot = this.schema.clone(attachment.doc);
        }
    }

    /** True when a diff-tracked attachment's content no longer matches its baseline. */
    private isSnapshotDirty(attachment: Attachment<TEntity>) {
        return this.dirtySnapshotHash(attachment) !== undefined;
    }

    private dirtySnapshotHash(attachment: Attachment<TEntity>) {
        if (attachment.snapshotHash == null) {
            return undefined;
        }

        const hash = this.contentHash(attachment.doc);

        return hash === attachment.snapshotHash ? undefined : hash;
    }

    private markedSnapshotHash(attachment: Attachment<TEntity>, changeType: EntityChangeType) {
        return changeType === "markedDirty" && attachment.snapshotHash != null ? this.contentHash(attachment.doc) : undefined;
    }

    private persistedStateOf(entity: InferType<TEntity>) {
        const attachment = this.canonicalAttachments.get(this.schema.getId(entity));

        if (attachment == null) {
            return entity;
        }

        const tracking = ChangeTracker.trackingOf(attachment);
        const restored = tracking?.isDirty === true ? this.restoreOriginals(attachment.doc, tracking.original) : undefined;

        return restored ?? attachment.snapshot ?? attachment.doc;
    }

    private removedKeys() {
        return this.removals.length === 0 ? undefined : new Set(this.removals.map(entity => this.schema.getId(entity)));
    }

    private storedMatchesUneditedState(attachment: Attachment<TEntity>, stored: InferType<TEntity>) {
        const tracking = ChangeTracker.trackingOf(attachment);

        if (tracking?.isDirty !== true) {
            return false;
        }

        const unedited = this.restoreOriginals(attachment.doc, tracking.original);

        return unedited != null && this.schema.compare(unedited, stored);
    }

    /**
     * An attachment's tracking state, without paying the proxy's `get` trap when possible.
     *
     * The fallback is not defensive padding — entities enriched without a proxy have no
     * `__tracking__` at attach time, and the pause bootstrap can install one afterwards.
     * Reading through `doc` in that case is exactly what the code did before the cache
     * existed, so the slow path is never wrong, only slow.
     */
    private static trackingOf<T extends {}>(attachment: Attachment<T>) {
        if (attachment.tracking != null) {
            return attachment.tracking;
        }

        const tracking = (attachment.doc as unknown as ChangeTrackedEntity<{}>).__tracking__;

        if (tracking != null) {
            attachment.tracking = tracking;
        }

        return tracking;
    }

    protected hasAttachmentsChanges() {

        let hasChanges = false;

        // `values()` rather than destructured entries: the key is unused here, and
        // destructuring allocates a two-element array per attachment.
        for (const canonicalAttachment of this.canonicalAttachments.values()) {

            const tracking = ChangeTracker.trackingOf(canonicalAttachment);

            if (tracking?.isDirty === true
                || canonicalAttachment.changeType !== "notModified"
                || this.isSnapshotDirty(canonicalAttachment)) {
                hasChanges = true;
                break
            }
        }

        return hasChanges;
    }

    private resolveTagCollection() {

        if (this._tagCollection == null) {
            this._tagCollection = new TagCollection();
        }

        return this._tagCollection;
    }

    mergeChanges(changes: SchemaPersistResult<TEntity>, sent: SchemaPersistChanges<TEntity>) {
        const { updates, adds } = changes;
        const sentAdditions = this.sentAdditions.get(sent.adds);
        const { settled: removals, remaining } = partitionSent(this.removals, this.sentRemovals.get(sent.removes) ?? []);
        const result: {
            updates: InferType<TEntity>[],
            adds: InferType<TEntity>[],
            removals: InferType<TEntity>[],
        } = {
            updates: new Array(updates.length),
            adds: new Array(adds.length),
            removals,
        }
        const sentByKey = this.sentUpdatesByKey(sent.updates);

        for (let i = 0, length = updates.length; i < length; i++) {
            const update = updates[i];
            const id = this.schema.getId(update);
            const found = this.canonicalAttachments.get(id);
            const foundDoc = found.doc;
            const deserializedUpdate = this.schema.deserialize(update);

            if (this.immutable.has(id)) {
                this.attach(id, deserializedUpdate as InferType<TEntity>, found.marks === sentByKey.get(id)?.marks ? "notModified" : "markedDirty");
                result.updates[i] = this.schema.clone(deserializedUpdate as InferType<TEntity>);
                continue;
            }

            const sentUpdate = sentByKey.get(id);
            const edited = sentUpdate?.snapshot == null ? [] : this.rootsEditedSince(foundDoc, sentUpdate.snapshot);

            result.updates[i] = edited.length === 0
                ? this.mergeTracked(found, deserializedUpdate, sentUpdate)
                : this.mergeKeepingSnapshotEdits(found, deserializedUpdate, edited);

            if (sentUpdate == null || found.marks === sentUpdate.marks) {
                found.changeType = "notModified";
            }
        }

        this.detach(removals);

        for (let i = 0, length = adds.length; i < length; i++) {
            const add = adds[i];

            // Need to deserialize so we can match properly
            const deserializedAdd = this.schema.deserialize(add);

            const found = this.additions.take(deserializedAdd);

            assertIsNotNull(found, () => {

                return `Cannot find internal addition, please check the following:
                
1. Entire document must be returned from the plugin for adds
2. Serialization/deserialization must be set at the schema level if the underlying datastore does not support certain types. Ex. a backend with no boolean type stores them as integers
3. If sending over HTTP, remember, undefined will be serialzied as null over the wire.  Please use .nullable().default(() => null) to replace optional properties

Canonical Documents: ${JSON.stringify([...this.canonicalAttachments.entries()], null, 2)}

Plugin Document: ${JSON.stringify(add, null, 2)}`
            });

            const id = this.schema.getId(add);
            const sentPaths = sentAdditions?.paths.get(found) ?? noSentPaths;
            const edited = isEditedSince(found, sentPaths);
            const slot = this.unsavedRows.get(found as object);
            const updated = updatedWhileSending(slot, found);
            const immutableEdits = updated === undefined ? {} : changesSince(found, updated);
            const sentEntity = sentAdditions?.serialized.get(found);
            const snapshotEdits = sentEntity === undefined ? [] : this.rootsChangedFrom(found as InferType<TEntity>, sentEntity);

            if (edited === false && snapshotEdits.length === 0) {
                this.schema.merge(found, deserializedAdd);
                markPersisted(found);
                result.adds[i] = this.schema.clone(found as InferType<TEntity>);
            }

            this.attach(id, found as InferType<TEntity>, "notModified");

            if (edited) {
                result.adds[i] = this.mergeTracked(this.canonicalAttachments.get(id), deserializedAdd, { key: id, paths: sentPaths, snapshot: undefined, marks: undefined });
            }

            if (snapshotEdits.length > 0) {
                result.adds[i] = this.mergeKeepingSnapshotEdits(this.canonicalAttachments.get(id), deserializedAdd, snapshotEdits);
            }

            if (slot != null) {
                slot.current = found;
                slot.state = "saved";
            }

            if (Object.keys(immutableEdits).length > 0) {
                this.immutable.update(found as InferType<TEntity>, immutableEdits, key => this.canonicalAttachments.get(key)?.doc);
            }
        }

        this.settleRemovedAttachments(removals);
        this.removals = remaining;
        this.settleAdditions(sent.adds);
        this.settleImmutableUpdates(sent.updates);

        return result;
    }

    private settleImmutableUpdates(sentUpdates: readonly EntityUpdateInfo<TEntity>[]) {
        if (this.immutable.size === 0) {
            return;
        }

        for (const info of sentUpdates) {
            const record = this.sentImmutableUpdates.get(info.entity);

            if (record != null) {
                this.immutable.settle(record.key, record.update, id => this.canonicalAttachments.get(id)?.doc);
            }
        }
    }

    private settleAdditions(sentAdds: readonly InferCreateType<TEntity>[]) {
        const kept = this.additions.size === 0 ? [] : partitionSent(this.additions.values(), this.sentAdditions.get(sentAdds)?.entities ?? []).remaining;

        if (kept.length !== this.additions.size) {
            this.additions.clear();

            for (const entity of kept) {
                this.additions.set(entity);
            }
        }

        this.unsavedSlots = settleUnsavedRows(this.unsavedSlots, new Set(kept));
    }

    private sentUpdatesByKey(sent: readonly EntityUpdateInfo<TEntity>[]) {
        const byKey = new Map<IdType, SentUpdate<TEntity>>();

        for (const info of sent) {
            const record = this.sentEdits.get(info.entity) ?? this.sentImmutableEdit(info.entity);

            if (record != null) {
                byKey.set(record.key, record);
            }
        }

        return byKey;
    }

    private sentImmutableEdit(entity: object): SentUpdate<TEntity> | undefined {
        const record = this.sentImmutableUpdates.get(entity);

        return record == null ? undefined : { key: record.key, paths: noSentPaths, snapshot: undefined, marks: record.marks };
    }

    private mergeTracked(found: Attachment<TEntity>, update: InferType<TEntity>, sentUpdate: SentUpdate<TEntity> | undefined) {
        const tracking = ChangeTracker.trackingOf(found);
        const target = (tracking?.raw ?? found.doc) as InferType<TEntity>;
        const pending = sentUpdate == null || tracking == null ? [] : pendingPaths(target, sentUpdate.paths, tracking.changes);
        const merged = pending.length === 0
            ? this.mergePersisted(target, update)
            : this.mergeKeepingEdits(target, update, tracking, pending);

        this.refreshSnapshot(found);

        return merged;
    }

    private rootsEditedSince(doc: InferType<TEntity>, sent: { hash: string; entity: InferType<TEntity> }) {
        return this.contentHash(doc) === sent.hash ? [] : this.rootsChangedFrom(doc, sent.entity);
    }

    private rootsChangedFrom(doc: InferType<TEntity>, sentEntity: object) {
        const current = this.schema.preprocess(doc);

        return this.rootProperties
            .filter(property => sameValue(valueAtKey(current, property.getResolvedName()), valueAtKey(sentEntity, property.getResolvedName())) === false)
            .map(property => property.name);
    }

    private mergeKeepingSnapshotEdits(found: Attachment<TEntity>, update: InferType<TEntity>, edited: readonly string[]) {
        const current = this.schema.clone(found.doc);
        const persisted = this.schema.clone(found.doc);

        this.schema.merge(persisted, update);
        this.schema.merge(found.doc, withCurrentRoots(update, current, edited, root => this.rootsByName.has(root)));
        found.snapshotHash = this.contentHash(persisted);

        if (found.snapshot != null) {
            found.snapshot = this.schema.clone(persisted);
        }

        return this.schema.clone(persisted);
    }

    private mergePersisted(target: InferType<TEntity>, update: InferType<TEntity>) {
        this.schema.merge(target, update);
        const merged = this.schema.clone(target);
        markPersisted(target);

        return merged;
    }

    private mergeKeepingEdits(
        target: InferType<TEntity>,
        update: InferType<TEntity>,
        tracking: NonNullable<ChangeTrackedEntity<{}>["__tracking__"]>,
        pending: readonly string[]
    ) {
        const current = this.schema.clone(target);
        const persisted = this.schema.clone(target);

        this.schema.merge(persisted, update);
        this.schema.merge(target, withCurrentRoots(update, current, pending, root => this.rootsByName.has(root)));
        keepPendingEdits(tracking, target, persisted, pending);

        return this.schema.clone(persisted);
    }

    private settleRemovedAttachments(removals: readonly InferType<TEntity>[]) {
        for (const removed of removals) {
            const found = this.canonicalAttachments.get(this.schema.getId(removed));

            if (found != null) {
                markPersisted(found.doc);
                this.refreshSnapshot(found);
            }
        }
    }

    prepareRemovals(): InferType<TEntity>[] {
        const entities: InferType<TEntity>[] = new Array(this.removals.length);
        for (let i = 0, length = this.removals.length; i < length; i++) {
            entities[i] = this.schema.prepare(this.persistedStateOf(this.removals[i]));
        }

        this.sentRemovals.set(entities, this.removals.slice());

        return entities;
    }

    getAttachmentsChanges(): EntityUpdateInfo<TEntity>[] {
        const changes: EntityUpdateInfo<TEntity>[] = [];
        const removedKeys = this.removedKeys();

        // This loop runs over EVERY attachment on EVERY save, so its body is kept inline and
        // free of anything proportional to attachment count. Two things were measured to
        // matter at 100k attachments and are deliberately absent:
        //
        //  - destructuring Map entries to get the id, which allocates a two-element array
        //    per attachment (hence `.values()`);
        //  - a per-attachment `immutable.has(id)` probe.
        //
        // Extracting the body into a helper method also cost measurably — one non-inlined
        // call per attachment — so it stays here despite the duplication with the immutable
        // pass below.
        for (const canonicalAttachment of this.canonicalAttachments.values()) {
            const tracking = ChangeTracker.trackingOf(canonicalAttachment);

            let changeType: EntityChangeType = "notModified";

            if (canonicalAttachment.changeType === "markedDirty") {
                changeType = "markedDirty"
            }

            // property changes are marked as not modified, we need to make
            // sure we check before we look at the change type
            if (tracking?.isDirty === true) {
                changeType = "propertiesChanged"
            }

            // Diff tracking: the caller mutated the canonical instance directly, so the
            // only evidence is the content hash diverging from the attach-time baseline.
            const dirtyHash = changeType === "notModified" ? this.dirtySnapshotHash(canonicalAttachment) : undefined;
            const snapshotDirty = dirtyHash !== undefined;
            const sentHash = dirtyHash ?? this.markedSnapshotHash(canonicalAttachment, changeType);

            if (snapshotDirty) {
                changeType = "propertiesChanged";
            }

            if (changeType === "notModified" || removedKeys?.has(canonicalAttachment.key) === true) {
                continue;
            }

            const rawDoc = (tracking?.raw ?? canonicalAttachment.doc) as InferType<TEntity>;
            const currentKey = this.schema.getId(rawDoc);

            if (currentKey !== canonicalAttachment.key) {
                throw new Error(
                    `Cannot change the key of a tracked entity in ${this.schema.collectionName}: ${JSON.stringify(canonicalAttachment.key)} became ${JSON.stringify(currentKey)}. ` +
                    `A key identifies the row, so remove the entity and add a new one instead.`
                );
            }

            const serializedEntity = this.schema.preprocess(rawDoc as InferCreateType<TEntity>);

            this.sentEdits.set(serializedEntity, {
                key: canonicalAttachment.key,
                paths: sentPathsOf(rawDoc, tracking?.changes ?? {}),
                snapshot: sentHash === undefined ? undefined : { hash: sentHash, entity: this.schema.preprocess(rawDoc as InferCreateType<TEntity>) },
                marks: canonicalAttachment.marks,
            });

            const delta = snapshotDirty || tracking == null
                ? ({} as InferType<TEntity>)
                : this.serializeDelta(serializedEntity, tracking.changes);

            const direct = snapshotDirty || tracking == null
                ? undefined
                : this.previousFromOriginals(tracking.original);

            if (direct !== undefined) {
                changes.push({ entity: serializedEntity, delta, changeType, previous: direct });
                continue;
            }

            const restored = snapshotDirty
                ? undefined
                // Proxy mode: originals are keyed by the same dotted paths as the changes, so
                // restoring them over a clone rebuilds the entity as it was.
                : this.restoreOriginals(rawDoc, tracking?.original);

            changes.push({
                entity: serializedEntity,
                delta,
                changeType,
                previous: snapshotDirty
                    // Diff mode: the baseline copy IS the previous entity, and the mode cannot
                    // say which property moved, so every root is reported.
                    ? this.serializePrevious(canonicalAttachment.snapshot, null)
                    : restored != null
                        ? this.serializePrevious(restored, tracking?.changes ?? null)
                        // Nothing was recorded as changed — `markDirty()` rather than an edit.
                        // The entity as it stands IS its previous state, and no property can be
                        // named, so every root is reported for the same reason diff does.
                        : this.serializePrevious(canonicalAttachment.doc, null),
            })
        }

        // An immutably-updated row is normally invisible to the loop above: `update()` never
        // touches the proxy, so the canonical document stays clean. The exception is a row
        // mutated BOTH ways before one save, which would otherwise be sent twice. Deduping
        // here rather than inside the loop keeps the cost proportional to the number of
        // changes instead of the number of attachments.
        if (this.immutable.size > 0 && changes.length > 0) {
            for (let i = changes.length - 1; i >= 0; i--) {
                if (this.immutable.has(this.schema.getId(changes[i].entity))) {
                    changes.splice(i, 1);
                }
            }
        }

        for (const [key, update] of this.immutable.entries()) {
            const serializedEntity = this.schema.preprocess(update.current);
            this.sentImmutableUpdates.set(serializedEntity, { key, update, marks: this.canonicalAttachments.get(key)?.marks });
            changes.push({
                entity: serializedEntity,
                delta: this.serializeDelta(serializedEntity, update.patch),
                changeType: "propertiesChanged",
                previous: this.serializePrevious(update.original, update.patch),
            });
        }

        return changes
    }

    /**
     * The changed properties of the entity, keyed by storage-side name, selected from the
     * COMPLETE already-serialized entity.
     *
     * Deliberately NOT `schema.serialize(patch)`. A patch is partial (and on the proxy path
     * it is a FLAT map keyed by dotted path, e.g. `{ "nested.inner.value": "y" }`), so
     * handing it to the generated serializer walks branches the patch omits — the depth-2
     * throw of defect #13 — and a dotted key never matches an entity-shaped walk at all.
     * Selecting changed roots out of the complete serialized entity sidesteps both: every
     * value has already been through its property's real serializer, and a dotted path only
     * needs its root segment to select the right storage key. A nested subtree is therefore
     * always sent whole, which is also what the JSON-column consumers require (a partial
     * subtree would overwrite the siblings that did not change).
     */
    /**
     * The entity as it was, rebuilt from a clone of what it is now.
     *
     * The proxy records the value each path held before its FIRST change and never overwrites
     * it (see the `set` trap in `SchemaDefinition`), so putting those values back produces the
     * state at the last save — not the state one edit ago. A property changed twice therefore
     * reports what it held before the first change, which is the only answer that lets a
     * consumer undo everything this save is about to do.
     *
     * Returns undefined when there is nothing to restore, so the caller reports no previous
     * values rather than the current ones dressed up as old.
     */
    private previousFromOriginals(originals: Record<string, any>) {
        if (this.mergeIsCompareGuarded === false) {
            return undefined;
        }

        let previous: Record<string, unknown> | undefined;

        for (const key in originals) {
            const property = this.rootsByName.get(key);

            if (property == null || property.isKey === true || property.isIdentity === true) {
                return undefined;
            }

            previous ??= {};
            previous[property.getResolvedName()] = originals[key];
        }

        return previous as InferType<TEntity> | undefined;
    }

    private restoreOriginals(doc: InferType<TEntity>, originals: Record<string, any> | undefined) {

        if (originals == null) {
            return undefined;
        }

        const paths = Object.keys(originals);

        if (paths.length === 0) {
            return undefined;
        }

        const restored = this.schema.clone(doc) as Record<string, any>;

        for (let p = 0, pathCount = paths.length; p < pathCount; p++) {
            const path = paths[p];
            const segments = path.split(".");
            let cursor: Record<string, any> | undefined = restored;

            for (let i = 0; i < segments.length - 1 && cursor != null; i++) {
                const next = cursor[segments[i]];
                cursor = next != null && typeof next === "object" ? next : undefined;
            }

            if (cursor == null) {
                // The parent no longer exists — it was replaced wholesale, so its own path
                // carries the previous value and this one has nothing to add.
                continue;
            }

            cursor[segments[segments.length - 1]] = originals[path];
        }

        return restored as InferType<TEntity>;
    }

    /**
     * Previous values in the same shape as a delta: storage-side names, serialized values.
     *
     * `patch` names which properties to report. Pass null to report every root, which is what
     * diff mode needs — a content hash cannot say which property moved.
     */
    private serializePrevious(previousEntity: InferType<TEntity> | undefined, patch: Record<string, any> | null) {

        if (previousEntity == null) {
            return undefined;
        }

        const serialized = this.schema.preprocess(previousEntity as InferCreateType<TEntity>);

        if (patch != null) {
            return this.serializeDelta(serialized, patch);
        }

        const previous: Record<string, unknown> = {};

        const rootProperties = this.rootProperties;

        for (let i = 0, length = rootProperties.length; i < length; i++) {
            const column = rootProperties[i].getResolvedName();
            previous[column] = (serialized as Record<string, unknown>)[column];
        }

        return previous as any;
    }

    private serializeDelta(serializedEntity: Record<string, unknown>, patch: Record<string, any>) {
        const delta: Record<string, unknown> = {};

        const keys = Object.keys(patch);

        for (let i = 0, length = keys.length; i < length; i++) {
            const rootKey = rootOf(keys[i]);
            const property = this.rootsByName.get(rootKey) ?? this.rootsByResolvedName.get(rootKey);

            if (property == null) {
                continue;
            }

            const column = property.getResolvedName();
            delta[column] = serializedEntity[column];
        }

        return delta as any;
    }

    /**
     * Applies a patch or updater to a row, resolving the caller's reference by id.
     *
     * The reference may be any generation of the row — only its id is read. See
     * ImmutableUpdates.update.
     */
    updateImmutable(entity: InferType<TEntity>, recipe: UpdateRecipe<TEntity>) {
        const unsaved = this.unsavedRows.get(entity as object);

        if (unsaved?.state === "pending") {
            return this.updateUnsaved(unsaved, recipe);
        }

        // A saved row is resolved through the slot rather than through the caller's
        // reference: an identity-keyed row only ever received its id on ONE generation, and
        // that is the one the slot holds.
        const resolvable = unsaved?.state === "saved"
            ? unsaved.current as InferType<TEntity>
            : entity;

        return this.immutable.update(
            resolvable,
            recipe,
            id => this.canonicalAttachments.get(id)?.doc
        );
    }

    /** Registers the first generation of an added row. */
    private trackUnsaved(entity: InferCreateType<TEntity>) {
        const slot: UnsavedRow<InferCreateType<TEntity>> = { current: entity, state: "pending", sending: undefined };

        this.unsavedRows.set(entity as object, slot);
        this.unsavedSlots.push(slot);
    }

    /**
     * Patches a row that has been added but not yet saved.
     *
     * The new value replaces the pending addition outright — there is no delta to record,
     * because an unsaved row is sent to the plugin whole. That also means a patch and a
     * later save produce one INSERT with the final values rather than an INSERT followed by
     * an UPDATE.
     *
     * The result is NOT frozen, even on an immutable collection. Freezing is deliberately
     * kept off the add path (see `QueryableExecutor.attachResults`) because `mergeChanges`
     * has to write the database's assigned identity back into the entity it just persisted.
     * Reads are frozen; a row you are still composing is not.
     */
    private updateUnsaved(slot: UnsavedRow<InferCreateType<TEntity>>, recipe: UpdateRecipe<TEntity>) {
        const base = slot.current;

        const next = typeof recipe === "function"
            ? recipe(base as InferType<TEntity>)
            : applyPatch(base as Record<string, any>, recipe) as InferType<TEntity>;

        if (slot.sending === undefined) {
            this.additions.replace(base, next as InferCreateType<TEntity>);
        }

        slot.current = next as InferCreateType<TEntity>;
        this.unsavedRows.set(next as object, slot);

        return next;
    }

    /** The current value of a row: its pending version if any, otherwise the attached one. */
    currentOf(entity: InferType<TEntity>) {
        const unsaved = this.unsavedRows.get(entity as object);

        if (unsaved?.state === "pending") {
            return unsaved.current as InferType<TEntity>;
        }

        const id = this.schema.getId(
            unsaved?.state === "saved" ? unsaved.current as InferType<TEntity> : entity
        );

        return this.immutable.current(id) ?? this.canonicalAttachments.get(id)?.doc;
    }

    markDirty(entities: InferType<TEntity>[]) {
        for (let i = 0, length = entities.length; i < length; ++i) {
            const entity = entities[i];
            const key = this.schema.getId(entity);
            const existing = this.canonicalAttachments.get(key);

            existing.changeType = "markedDirty";
            existing.marks = (existing.marks ?? 0) + 1;
        }
    }

    isAttachedId(id: IdType) {
        return this.canonicalAttachments.has(id);
    }

    isAttached(entity: InferType<TEntity>) {
        const key = this.schema.getId(entity);
        return this.canonicalAttachments.has(key);
    }

    getAttached(entity: InferType<TEntity>) {
        const key = this.schema.getId(entity);

        const found = this.canonicalAttachments.get(key);

        if (found == null) {
            return undefined;
        }

        if (found.changeType === "notModified") {
            const resolvedChangeType = this.resolveChangeType(found.doc) === "propertiesChanged" || this.isSnapshotDirty(found)
                ? "propertiesChanged"
                : "notModified";

            return {
                doc: found.doc,
                changeType: resolvedChangeType as EntityChangeType
            }
        }

        return found;
    }

    findAttached(selector: GenericFunction<InferType<TEntity>, boolean>) {
        for (const canonicalAttachment of this.canonicalAttachments.values()) {
            const document = canonicalAttachment.doc;
            if (selector(document)) {
                return document;
            }
        }

        return undefined;
    }

    filterAttached(selector: GenericFunction<InferType<TEntity>, boolean>) {
        const result: InferType<TEntity>[] = [];
        for (const canonicalAttachment of this.canonicalAttachments.values()) {
            const document = canonicalAttachment.doc;
            if (selector(document) === false) {
                continue;
            }

            result.push(document);
        }

        return result;
    }

    private resolveChangeType(entity: InferType<TEntity>): EntityChangeType {
        const changeTrackedDoc = entity as unknown as ChangeTrackedEntity<{}>;

        if (changeTrackedDoc.__tracking__?.isDirty === true) {
            return "propertiesChanged"
        }

        return "notModified";
    }

    // Checks to see if the entity already has a canonical attachment; if so merge, otherwise attach.
    resolve(entity: InferType<TEntity>, tag: unknown | null, options?: { merge?: boolean, adopt?: boolean }) {

        const key = this.schema.getId(entity);
        const existing = this.canonicalAttachments.get(key);

        if (existing != null) {

            // An explicit attach adopts the caller's instance as the canonical: the
            // caller will mutate THAT instance, and keeping a previously attached copy
            // canonical would silently drop those mutations on save. The caller's values
            // are authoritative — nothing is merged from the replaced copy
            if (options?.adopt === true && existing.doc !== entity) {
                this.attach(key, entity, existing.changeType);

                if (tag != null) {
                    const tagCollection = this.resolveTagCollection();
                    tagCollection.set(entity, tag);
                }

                return entity;
            }

            if (options?.merge === true) {
                if (this.isSnapshotDirty(existing) || this.storedMatchesUneditedState(existing, entity)) {
                    if (tag != null) {
                        this.resolveTagCollection().set(existing, tag);
                    }

                    return existing.doc;
                }

                const unchanged = this.mergeIsCompareGuarded
                    && this.schema.compare((existing.tracking?.raw ?? existing.doc) as InferType<TEntity>, entity);

                if (unchanged === false) {
                    this.schema.merge(existing.doc, entity);
                }

                const wasClean = ChangeTracker.trackingOf(existing)?.isDirty !== true;

                clearRemovedValues(existing.doc as Record<string, unknown>, entity as Record<string, unknown>, this.schema.properties as PropertyInfo<{}>[]);

                if (wasClean) {
                    markPersisted(existing.doc);
                }

                // The merged read is database truth over a clean entity — re-baseline, or
                // the merged-in values would read as local edits on the next save.
                this.refreshSnapshot(existing);
            }

            if (tag != null) {
                const tagCollection = this.resolveTagCollection();
                tagCollection.set(existing, tag);
            }

            return existing.doc
        }


        const changeType = this.resolveChangeType(entity);
        this.attach(key, entity, changeType);

        if (tag != null) {
            const tagCollection = this.resolveTagCollection();
            tagCollection.set(entity, tag);
        }

        return entity;
    }

    resolveMany(entities: InferType<TEntity>[], tag: unknown | null, options?: { merge?: boolean, adopt?: boolean }) {
        const result: InferType<TEntity>[] = new Array(entities.length);

        for (let i = 0, length = entities.length; i < length; i++) {
            result[i] = this.resolve(entities[i], tag, options);
        }

        return result;
    }

    /** Declared by `CollectionBuilder.softDelete`; see that method. */
    enableSoftDelete(configuration: SoftDeleteConfiguration<TEntity>) {
        this.softDelete = configuration;
    }

    /**
     * Stamps the soft-delete property instead of queuing a removal.
     *
     * Done here rather than in each collection because there is more than one way to reach a
     * removal — `remove(entity)`, `removeAsync(...entities)` and a queryable's `.removeAsync()`
     * all arrive at this method — and a soft delete that only covered some of them would leave
     * rows genuinely deleted through the path nobody remembered to change.
     *
     * An immutable collection takes the patch route `update()` already uses. Testing the
     * collection's declared mode rather than `Object.isFrozen` on the entity: a row is frozen
     * when it is READ, so an entity that has only ever been added is not frozen yet, and the
     * assignment would succeed while the immutable collection — which detects changes through
     * patches, not mutations — recorded nothing at all. The row would stay visible with no
     * error anywhere.
     */
    private stampAsDeleted(entities: InferType<TEntity>[]) {
        const { propertyName, stamp } = this.softDelete!;

        for (let i = 0, length = entities.length; i < length; i++) {
            const entity = entities[i];

            if (this.changeTrackingType === "immutable") {
                // A patch object rather than an updater function: an updater has to return a
                // whole entity and its delta is then derived by diffing, which is work and
                // precision this does not need. The patch IS the delta.
                this.updateImmutable(entity, { [propertyName]: stamp() });
                continue;
            }

            (entity as Record<string, unknown>)[propertyName] = stamp();
        }
    }

    remove(entities: InferType<TEntity>[], tag: unknown | null, done: CallbackResult<InferType<TEntity>[]>) {
        try {
            if (this.softDelete != null) {
                this.stampAsDeleted(entities);

                if (tag != null) {
                    this.resolveTagCollection().setMany(entities, tag);
                }

                done(Result.success(entities));
                return;
            }

            const removals = this.removals;
            const length = entities.length;

            for (let i = 0; i < length; i++) {
                removals.push(entities[i]);
            }

            for (let i = 0; i < length; i++) {
                this.immutable.forget(this.schema.getId(entities[i]));
            }

            if (tag != null) {
                const tagCollection = this.resolveTagCollection();
                tagCollection.setMany(entities, tag);
            }

            done(Result.success(entities));
        } catch (error) {
            done(Result.error(error));
        }
    }

    replaceAttachment(existingEntity: InferType<TEntity> | InferCreateType<TEntity>, newEntity: InferType<TEntity> | InferCreateType<TEntity>) {
        for (const [key, canonicalAttachment] of this.canonicalAttachments) {

            if (canonicalAttachment.doc === existingEntity) {
                this.attach(key, newEntity as InferType<TEntity>, canonicalAttachment.changeType);
                return;
            }
        }
    }

    hasChanges(): boolean {
        return this.additions.size > 0 || this.removals.length > 0 || this.immutable.hasChanges() || this.hasAttachmentsChanges() === true;
    }

    /**
     * @param changeTrackingType supplied by the collection. It used to be hardcoded to
     *   "proxy", which made `.immutable()` and `.diff()` leak proxies through the back door:
     *   an added entity became the canonical attachment, so every later read of that row
     *   handed back the proxy no matter what the query asked for.
     */
    add(
        entities: InferCreateType<TEntity>[],
        tag: unknown | null,
        done: CallbackResult<InferType<TEntity>[]>,
        changeTrackingType: ChangeTrackingType = "proxy"
    ) {
        try {
            const length = entities.length;
            const result: InferType<TEntity>[] = new Array(length);
            const tagCollection = tag != null ? this.resolveTagCollection() : null;

            for (let i = 0; i < length; i++) {
                const entity = this.schema.enrich(entities[i], changeTrackingType);
                this.additions.set(entity);
                this.trackUnsaved(entity);
                result[i] = entity as InferType<TEntity>;

                if (tagCollection != null) {
                    tagCollection.set(entity, tag);
                }
            }

            done(Result.success(result));
        } catch (e: any) {
            done(Result.error(e));
        }
    }

    // Use a generator so we don't need to inject another done function so we can set the addition in the add function
    *instance(entities: InferCreateType<TEntity>[], changeTrackingType: ChangeTrackingType) {
        for (let i = 0, length = entities.length; i < length; ++i) {
            yield this.schema.enrich(entities[i], changeTrackingType);
        }
    }

    postprocess(entities: InferType<TEntity>[], changeTrackingType: ChangeTrackingType) {
        const result = new Array(entities.length);

        for (let i = 0, length = entities.length; i < length; i++) {
            result[i] = this.schema.postprocess(entities[i], changeTrackingType);
        }

        return result;
    }

    enrich(entities: InferType<TEntity>[], changeTrackingType: ChangeTrackingType) {
        const result = new Array(entities.length);

        for (let i = 0, length = entities.length; i < length; i++) {
            result[i] = this.schema.enrich(entities[i], changeTrackingType);
        }

        return result;
    }

    detach(entities: InferType<TEntity>[]): InferType<TEntity>[] {
        const result: InferType<TEntity>[] = [];

        for (let i = 0, length = entities.length; i < length; i++) {
            const entity = entities[i];
            const id = this.schema.getId(entity);

            const found = this.canonicalAttachments.get(id);

            if (found === undefined) {
                continue;
            }

            this.canonicalAttachments.delete(id);
            result.push(found.doc);
        }

        return result;
    }

    prepareAdditions(): InferCreateType<TEntity>[] {
        if (this.additions.size === 0) {
            return [];
        }

        const isInFlight = (entity: InferCreateType<TEntity>) => isSending(this.unsavedRows, entity);

        this.additions.reindex(isInFlight);

        const sent = this.additions.values().filter(entity => isInFlight(entity) === false);
        const paths = new Map<InferCreateType<TEntity>, SentPaths>();
        const serialized = new Map<InferCreateType<TEntity>, object>();
        const keepsSerialized = this.changeTrackingType === "diff";
        const result = sent.map(entity => {
            const tracking = trackingOfEntity(entity);
            const prepared = this.schema.preprocess(entity) as InferCreateType<TEntity>;

            if (tracking?.isDirty === true) {
                paths.set(entity, sentPathsOf(tracking.raw ?? entity, tracking.changes));
            }

            if (keepsSerialized) {
                serialized.set(entity, this.schema.preprocess(entity));
            }

            return prepared;
        });

        this.sentAdditions.set(result, { entities: sent, paths, serialized });

        return result;
    }

    beginSave(sentAdds: readonly InferCreateType<TEntity>[]) {
        markSending(this.unsavedRows, this.sentAdditions.get(sentAdds)?.entities ?? []);
    }

    endSave(sentAdds: readonly InferCreateType<TEntity>[]) {
        releaseSending(this.unsavedRows, this.sentAdditions.get(sentAdds)?.entities ?? [], (sent, current) => this.additions.replace(sent, current));
    }

    clearChanges() {
        this.additions.clear();
        this.removals = [];
        this.unsavedSlots = settleUnsavedRows(this.unsavedSlots, new Set());
        this.immutable.clear();
    }
}   