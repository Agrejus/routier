import { InferCreateType, InferType } from "@routier/core/schema";
import { applyPatch, UpdateRecipe } from "./ImmutableUpdates";
import { UnsavedRow } from "./settledChanges";
import { TrackerState } from "./trackerState";

export function updateImmutable<TEntity extends {}>(state: TrackerState<TEntity>, entity: InferType<TEntity>, recipe: UpdateRecipe<TEntity>) {
    const unsaved = state.unsavedRows.get(entity as object);

    if (unsaved?.state === "pending") {
        return updateUnsaved(state, unsaved, recipe);
    }

    const resolvable = unsaved?.state === "saved"
        ? unsaved.current as InferType<TEntity>
        : entity;

    return state.immutable.update(
        resolvable,
        recipe,
        id => state.canonicalAttachments.get(id)?.doc
    );
}

export function trackUnsaved<TEntity extends {}>(state: TrackerState<TEntity>, entity: InferCreateType<TEntity>) {
    const slot: UnsavedRow<InferCreateType<TEntity>> = { current: entity, state: "pending", sending: undefined };

    state.unsavedRows.set(entity as object, slot);
    state.unsavedSlots.push(slot);
}

function updateUnsaved<TEntity extends {}>(state: TrackerState<TEntity>, slot: UnsavedRow<InferCreateType<TEntity>>, recipe: UpdateRecipe<TEntity>) {
    const base = slot.current;

    const next = typeof recipe === "function"
        ? recipe(base as InferType<TEntity>)
        : applyPatch(base as Record<string, any>, recipe) as InferType<TEntity>;

    if (slot.sending === undefined) {
        state.additions.replace(base, next as InferCreateType<TEntity>);
    }

    slot.current = next as InferCreateType<TEntity>;
    state.unsavedRows.set(next as object, slot);

    return next;
}

export function currentOf<TEntity extends {}>(state: TrackerState<TEntity>, entity: InferType<TEntity>) {
    const unsaved = state.unsavedRows.get(entity as object);

    if (unsaved?.state === "pending") {
        return unsaved.current as InferType<TEntity>;
    }

    const id = state.schema.getId(
        unsaved?.state === "saved" ? unsaved.current as InferType<TEntity> : entity
    );

    return state.immutable.current(id) ?? state.canonicalAttachments.get(id)?.doc;
}
