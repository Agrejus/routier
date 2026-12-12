import { expect } from '@jest/globals';
import { s, type InferType } from '@routier/core/schema';
import { MemoryPlugin } from '@routier/memory-plugin';
import type { DbPluginBulkPersistEvent } from '@routier/core/plugins';
import type { BulkPersistResult } from '@routier/core/collections';
import { PluginEventResult, type PluginEventCallbackPartialResult } from '@routier/core/results';
import { uuid } from '@routier/core/utilities';
import { describeChart } from '../../../tooling/formal/src/charts/describeChart';
import { entityChangeTrackingChart } from '../../../tooling/formal/charts/entityChangeTracking';
import { DataStore } from '../DataStore';

const itemSchema = s.define('trackedItems', { id: s.string().key(), name: s.string() }).compile();

type Item = InferType<typeof itemSchema>;

class ItemStore extends DataStore {
    items = this.collection(itemSchema).proxy().create();
}

class HeldSaves extends MemoryPlugin {
    held: { event: DbPluginBulkPersistEvent; done: PluginEventCallbackPartialResult<BulkPersistResult> }[] = [];

    override bulkPersist(event: DbPluginBulkPersistEvent, done: PluginEventCallbackPartialResult<BulkPersistResult>): void {
        this.held.push({ event, done });
    }

    release(succeed: boolean) {
        for (const { event, done } of this.held.splice(0)) {
            if (succeed) {
                super.bulkPersist(event, done);
            } else {
                done(PluginEventResult.error(event.id, new Error('the database refused the save')));
            }
        }
    }
}

type Subject = {
    plugin: HeldSaves;
    store: ItemStore;
    reader: ItemStore;
    entity: Item | null;
    edits: number;
    stored: string | null;
    sent: string | null;
    removing: boolean;
    saving: Promise<boolean> | null;
};

const latestName = (subject: Subject) => `v${subject.edits}`;

const trackedEntity = (subject: Subject): Item => {
    if (subject.entity === null) {
        throw new Error('no entity was added');
    }
    return subject.entity;
};

const finishSave = async (subject: Subject, succeed: boolean) => {
    subject.plugin.release(succeed);
    expect(await subject.saving).toBe(succeed);
    subject.saving = null;
    if (succeed) {
        subject.stored = subject.removing ? null : subject.sent;
        subject.removing = false;
    }
};

const storedNames = async (subject: Subject) => (await subject.reader.items.toArrayAsync()).map(item => item.name);

const pending = async (subject: Subject) => {
    const changes = (await subject.store.previewChangesAsync()).get(itemSchema.id);
    return { adds: changes?.adds.length ?? 0, updates: changes?.updates.length ?? 0, removes: changes?.removes.length ?? 0 };
};

const expectSettled = async (subject: Subject, hasChanges: boolean) => {
    expect(subject.plugin.held).toHaveLength(0);
    expect(await subject.store.hasChangesAsync()).toBe(hasChanges);
    expect(await storedNames(subject)).toEqual(subject.stored === null ? [] : [subject.stored]);
};

const expectSaveHeld = async (subject: Subject) => {
    expect(subject.plugin.held).toHaveLength(1);
    expect(subject.entity?.name).toBe(latestName(subject));
    expect(await storedNames(subject)).toEqual(subject.stored === null ? [] : [subject.stored]);
};

describeChart('a proxy collection over a memory plugin', entityChangeTrackingChart, {
    start: (): Subject => {
        const plugin = new HeldSaves(`tracked-${uuid(8)}`);
        return { plugin, store: new ItemStore(plugin), reader: new ItemStore(plugin), entity: null, edits: 0, stored: null, sent: null, removing: false, saving: null };
    },
    stop: async subject => {
        subject.plugin.release(false);
        await subject.saving;
        subject.store[Symbol.dispose]();
        subject.reader[Symbol.dispose]();
    },
    events: {
        ADD: async subject => {
            const [added] = await subject.store.items.addAsync({ id: 'e1', name: latestName(subject) });
            subject.entity = added ?? null;
        },
        EDIT: subject => {
            subject.edits += 1;
            trackedEntity(subject).name = latestName(subject);
        },
        REMOVE: async subject => {
            subject.removing = true;
            await subject.store.items.removeAsync(trackedEntity(subject));
        },
        SAVE: subject => {
            subject.sent = latestName(subject);
            subject.saving = subject.store.saveChangesAsync().then(() => true, () => false);
        },
        SAVED: subject => finishSave(subject, true),
        SAVE_FAILED: subject => finishSave(subject, false),
    },
    states: {
        untracked: subject => expectSettled(subject, false),
        added: async subject => {
            await expectSettled(subject, true);
            expect(await pending(subject)).toEqual({ adds: 1, updates: 0, removes: 0 });
        },
        savingAdd: expectSaveHeld,
        clean: async subject => {
            await expectSettled(subject, false);
            expect(subject.entity?.name).toBe(subject.stored);
        },
        dirty: async subject => {
            await expectSettled(subject, true);
            expect(subject.entity?.name).toBe(latestName(subject));
            expect(await pending(subject)).toEqual({ adds: 0, updates: 1, removes: 0 });
        },
        saving: expectSaveHeld,
        editedWhileSaving: async subject => {
            await expectSaveHeld(subject);
            expect(subject.entity?.name).not.toBe(subject.sent);
        },
        removed: async subject => {
            await expectSettled(subject, true);
            expect(await pending(subject)).toMatchObject({ adds: 0, removes: 1 });
        },
        savingRemoval: expectSaveHeld,
        deleted: async subject => {
            await expectSettled(subject, false);
            expect(subject.store.items.attachments.has(trackedEntity(subject))).toBe(false);
        },
    },
}, {
    'editedWhileSaving -SAVED-> dirty': '#77',
});
