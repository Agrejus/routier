import { describe, expect, it } from '@jest/globals';
import { BulkPersistChanges, SchemaCollection, type BulkPersistResult } from '@routier/core/collections';
import type { DbPluginBulkPersistEvent, DbPluginEvent, DbPluginQueryEvent, IDbPlugin, ITranslatedValue } from '@routier/core/plugins';
import { PluginEventResult, Result, type PluginEventCallbackPartialResult, type PluginEventCallbackResult } from '@routier/core/results';
import { s, type InferRoot } from '@routier/core/schema';
import { PluginSyncEngine, type PersistAckMode } from './PluginSyncEngine';

const rows = s.define('rowOrderRows', {
    id: s.string().key(),
    title: s.string(),
}).compile();

type Pending = { readonly event: DbPluginBulkPersistEvent; readonly done: PluginEventCallbackPartialResult<BulkPersistResult> };

class HeldPlugin implements IDbPlugin {
    readonly databaseName: string;
    readonly pending: Pending[] = [];
    readonly started: string[] = [];

    constructor(name: string) {
        this.databaseName = name;
    }

    query<TRoot extends {}, TShape>(event: DbPluginQueryEvent<TRoot, TShape>, done: PluginEventCallbackResult<ITranslatedValue<TShape>>): void {
        done(PluginEventResult.error(event.id, new Error('not read in these tests')));
    }

    bulkPersist(event: DbPluginBulkPersistEvent, done: PluginEventCallbackPartialResult<BulkPersistResult>): void {
        this.started.push(event.id);
        this.pending.push({ event, done });
    }

    destroy(event: DbPluginEvent, done: PluginEventCallbackResult<never>): void {
        done(PluginEventResult.success(event.id));
    }

    answer(id: string, ok = true): void {
        const index = this.pending.findIndex(entry => entry.event.id === id);
        const [entry] = this.pending.splice(index, 1);
        entry.done(ok
            ? PluginEventResult.success(id, entry.event.operation.toResult())
            : PluginEventResult.error(id, new Error(`${this.databaseName} refused ${id}`)));
    }
}

class InstantPlugin extends HeldPlugin {
    override bulkPersist(event: DbPluginBulkPersistEvent, done: PluginEventCallbackPartialResult<BulkPersistResult>): void {
        this.started.push(event.id);
        done(PluginEventResult.success(event.id, event.operation.toResult()));
    }
}

const saveOf = (id: string, rowIds: readonly string[]): DbPluginBulkPersistEvent => {
    const operation = new BulkPersistChanges();
    const changes = operation.resolve<InferRoot<typeof rows>>(rows.id);
    rowIds.forEach(rowId => changes.updates.push({ entity: { id: rowId, title: id }, changeType: 'markedDirty', delta: {} }));
    return { id, schemas: new SchemaCollection().set(rows.id, rows), source: 'test', action: 'persist', operation };
};

const flush = () => new Promise(resolve => setImmediate(resolve));

const setUp = (persistAckMode: PersistAckMode, mirrorCount = 1) => {
    const source = new InstantPlugin('source');
    const mirrors = Array.from({ length: mirrorCount }, (_, index) => new HeldPlugin(`mirror${index}`));
    const engine = new PluginSyncEngine({ source, mirrorPlugins: mirrors, persistAckMode, pluginCallTimeoutMs: 0 });
    const answered: string[] = [];
    const save = (event: DbPluginBulkPersistEvent) => engine.bulkPersist(event, result => answered.push(`${result.ok === Result.SUCCESS}:${event.id}`));
    return { mirrors, answered, save };
};

describe('PluginSyncEngine orders mirror writes per row', () => {
    it.each(['after-source', 'after-all'] as const)('holds a second save of one row off the mirror until the first settles (%s)', async (mode) => {
        const { mirrors: [mirror], save } = setUp(mode);

        save(saveOf('e1', ['a']));
        save(saveOf('e2', ['a']));
        await flush();

        expect(mirror.started).toEqual(['e1']);

        mirror.answer('e1');
        await flush();

        expect(mirror.started).toEqual(['e1', 'e2']);
    });

    it.each(['after-source', 'after-all'] as const)('sends saves of different rows to the mirror side by side (%s)', async (mode) => {
        const { mirrors: [mirror], save } = setUp(mode);

        save(saveOf('e1', ['a']));
        save(saveOf('e2', ['b']));
        await flush();

        expect(mirror.started).toEqual(['e1', 'e2']);
    });

    it('sends saves with no rows to the mirror side by side', async () => {
        const { mirrors: [mirror], save } = setUp('after-source');

        save(saveOf('e1', []));
        save(saveOf('e2', []));
        await flush();

        expect(mirror.started).toEqual(['e1', 'e2']);
    });

    it('holds a save that touches two rows until each earlier save of either row settles', async () => {
        const { mirrors: [mirror], save } = setUp('after-source');

        save(saveOf('e1', ['a']));
        save(saveOf('e2', ['b']));
        save(saveOf('e3', ['a', 'b']));
        await flush();
        mirror.answer('e1');
        await flush();

        expect(mirror.started).toEqual(['e1', 'e2']);

        mirror.answer('e2');
        await flush();

        expect(mirror.started).toEqual(['e1', 'e2', 'e3']);
    });

    it('still sends the next save of a row after the mirror refused the earlier one', async () => {
        const { mirrors: [mirror], save, answered } = setUp('after-all');

        save(saveOf('e1', ['a']));
        save(saveOf('e2', ['a']));
        await flush();
        mirror.answer('e1', false);
        await flush();

        expect(mirror.started).toEqual(['e1', 'e2']);

        mirror.answer('e2');
        await flush();

        expect(answered).toEqual(['true:e1', 'true:e2']);
    });

    it('still sends the next save of a row after the earlier mirror call timed out', async () => {
        const source = new InstantPlugin('source');
        const mirror = new HeldPlugin('mirror');
        const engine = new PluginSyncEngine({ source, mirrorPlugins: [mirror], persistAckMode: 'after-source', pluginCallTimeoutMs: 5 });

        engine.bulkPersist(saveOf('e1', ['a']), () => undefined);
        engine.bulkPersist(saveOf('e2', ['a']), () => undefined);
        await flush();

        expect(mirror.started).toEqual(['e1']);

        await new Promise(resolve => setTimeout(resolve, 20));

        expect(mirror.started).toEqual(['e1', 'e2']);
    });

    it('orders each mirror on its own, so a slow mirror does not hold another', async () => {
        const { mirrors: [slow, fast], save } = setUp('after-source', 2);

        save(saveOf('e1', ['a']));
        save(saveOf('e2', ['a']));
        await flush();
        fast.answer('e1');
        await flush();

        expect(slow.started).toEqual(['e1']);
        expect(fast.started).toEqual(['e1', 'e2']);
    });

    it('answers an after-source save of a held row at once', async () => {
        const { save, answered } = setUp('after-source');

        save(saveOf('e1', ['a']));
        save(saveOf('e2', ['a']));
        await flush();

        expect(answered).toEqual(['true:e1', 'true:e2']);
    });
});
