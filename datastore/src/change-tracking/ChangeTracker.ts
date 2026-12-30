import { ChangeTrackingType, CompiledSchema, IdType, InferCreateType, InferType } from "@routier/core/schema";
import { SoftDeleteConfiguration } from "../collection-builder/softDelete";
import { EntityUpdateInfo } from "@routier/core/plugins";
import { SchemaPersistChanges, SchemaPersistResult, TagCollection } from "@routier/core/collections";
import { GenericFunction } from "@routier/core/types";
import { CallbackResult, Result } from "@routier/core/results";
import { ImmutableUpdates, UpdateRecipe } from "./ImmutableUpdates";
import { hasAttachmentsChanges } from "./attachmentTracking";
import { getAttachmentsChanges, prepareAdditions } from "./preparingSave";
import { prepareRemovals, remove } from "./removals";
import { detach, filterAttached, findAttached, getAttached, markDirty, replaceAttachment, resolve, resolveMany } from "./resolveAttachments";
import { mergeChanges } from "./settlingSave";
import { settleUnsavedRows } from "./settledChanges";
import { markSending, releaseSending } from "./sendingAdditions";
import { copyOfTags, settleSentTags } from "./sentTags";
import { createTrackerState, resolveTagCollection, TrackerState } from "./trackerState";
import { currentOf, trackUnsaved, updateImmutable } from "./unsavedRows";

export class ChangeTracker<TEntity extends {}> {

    private readonly state: TrackerState<TEntity>;
    readonly immutable: ImmutableUpdates<TEntity>

    constructor(
        schema: CompiledSchema<TEntity>,
    ) {
        this.state = createTrackerState(schema);
        this.immutable = this.state.immutable;
    }

    get changeTrackingType(): ChangeTrackingType {
        return this.state.changeTrackingType;
    }

    set changeTrackingType(changeTrackingType: ChangeTrackingType) {
        this.state.changeTrackingType = changeTrackingType;
    }

    tags = {
        get: () => resolveTagCollection(this.state),
        destroy: () => { this.state.tagCollection = null; },
        sendable: () => copyOfTags(resolveTagCollection(this.state)),
        settle: (sent: TagCollection) => settleSentTags(this.state.tagCollection, sent),
    }

    mergeChanges(changes: SchemaPersistResult<TEntity>, sent: SchemaPersistChanges<TEntity>) {
        return mergeChanges(this.state, changes, sent);
    }

    prepareRemovals(): InferType<TEntity>[] {
        return prepareRemovals(this.state);
    }

    getAttachmentsChanges(): EntityUpdateInfo<TEntity>[] {
        return getAttachmentsChanges(this.state);
    }

    updateImmutable(entity: InferType<TEntity>, recipe: UpdateRecipe<TEntity>) {
        return updateImmutable(this.state, entity, recipe);
    }

    currentOf(entity: InferType<TEntity>) {
        return currentOf(this.state, entity);
    }

    markDirty(entities: InferType<TEntity>[]) {
        markDirty(this.state, entities);
    }

    isAttachedId(id: IdType) {
        return this.state.canonicalAttachments.has(id);
    }

    isAttached(entity: InferType<TEntity>) {
        const key = this.state.schema.getId(entity);
        return this.state.canonicalAttachments.has(key);
    }

    getAttached(entity: InferType<TEntity>) {
        return getAttached(this.state, entity);
    }

    findAttached(selector: GenericFunction<InferType<TEntity>, boolean>) {
        return findAttached(this.state, selector);
    }

    filterAttached(selector: GenericFunction<InferType<TEntity>, boolean>) {
        return filterAttached(this.state, selector);
    }

    resolve(entity: InferType<TEntity>, tag: unknown | null, options?: { merge?: boolean, adopt?: boolean }) {
        return resolve(this.state, entity, tag, options);
    }

    resolveMany(entities: InferType<TEntity>[], tag: unknown | null, options?: { merge?: boolean, adopt?: boolean }) {
        return resolveMany(this.state, entities, tag, options);
    }

    enableSoftDelete(configuration: SoftDeleteConfiguration<TEntity>) {
        this.state.softDelete = configuration;
    }

    remove(entities: InferType<TEntity>[], tag: unknown | null, done: CallbackResult<InferType<TEntity>[]>) {
        remove(this.state, entities, tag, done);
    }

    replaceAttachment(existingEntity: InferType<TEntity> | InferCreateType<TEntity>, newEntity: InferType<TEntity> | InferCreateType<TEntity>) {
        replaceAttachment(this.state, existingEntity, newEntity);
    }

    hasChanges(): boolean {
        return this.state.additions.size > 0 || this.state.removals.length > 0 || this.state.immutable.hasChanges() || hasAttachmentsChanges(this.state) === true;
    }

    add(
        entities: InferCreateType<TEntity>[],
        tag: unknown | null,
        done: CallbackResult<InferType<TEntity>[]>,
        changeTrackingType: ChangeTrackingType = "proxy"
    ) {
        try {
            const length = entities.length;
            const result: InferType<TEntity>[] = new Array(length);
            const tagCollection = tag != null ? resolveTagCollection(this.state) : null;

            for (let i = 0; i < length; i++) {
                const entity = this.state.schema.enrich(entities[i], changeTrackingType);
                this.state.additions.set(entity);
                trackUnsaved(this.state, entity);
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

    *instance(entities: InferCreateType<TEntity>[], changeTrackingType: ChangeTrackingType) {
        for (let i = 0, length = entities.length; i < length; ++i) {
            yield this.state.schema.enrich(entities[i], changeTrackingType);
        }
    }

    postprocess(entities: InferType<TEntity>[], changeTrackingType: ChangeTrackingType) {
        const result = new Array(entities.length);

        for (let i = 0, length = entities.length; i < length; i++) {
            result[i] = this.state.schema.postprocess(entities[i], changeTrackingType);
        }

        return result;
    }

    enrich(entities: InferType<TEntity>[], changeTrackingType: ChangeTrackingType) {
        const result = new Array(entities.length);

        for (let i = 0, length = entities.length; i < length; i++) {
            result[i] = this.state.schema.enrich(entities[i], changeTrackingType);
        }

        return result;
    }

    detach(entities: InferType<TEntity>[]): InferType<TEntity>[] {
        return detach(this.state, entities);
    }

    prepareAdditions(): InferCreateType<TEntity>[] {
        return prepareAdditions(this.state);
    }

    beginSave(sentAdds: readonly InferCreateType<TEntity>[]) {
        markSending(this.state.unsavedRows, this.state.sentAdditions.get(sentAdds)?.entities ?? []);
    }

    endSave(sentAdds: readonly InferCreateType<TEntity>[]) {
        releaseSending(this.state.unsavedRows, this.state.sentAdditions.get(sentAdds)?.entities ?? [], (sent, current) => this.state.additions.replace(sent, current));
    }

    clearChanges() {
        this.state.additions.clear();
        this.state.removals = [];
        this.state.unsavedSlots = settleUnsavedRows(this.state.unsavedSlots, new Set());
        this.state.immutable.clear();
    }
}
