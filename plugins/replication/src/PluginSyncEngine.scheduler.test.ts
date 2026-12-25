import { describe, expect, it } from '@jest/globals';
import fc from 'fast-check';
import { BulkPersistChanges, SchemaCollection, type BulkPersistResult } from '@routier/core/collections';
import type { DbPluginBulkPersistEvent, DbPluginEvent, DbPluginQueryEvent, IDbPlugin, ITranslatedValue } from '@routier/core/plugins';
import { PluginEventResult, Result, type PluginEventCallbackPartialResult, type PluginEventCallbackResult } from '@routier/core/results';
import { s, type InferRoot } from '@routier/core/schema';
import { PluginSyncEngine, type MirrorFailureMode } from './PluginSyncEngine';

type Behavior = 'ok' | 'fail' | 'applyThenFail' | 'okTwice';

class ScheduledPlugin implements IDbPlugin {
    readonly databaseName: string;
    readonly applied: string[] = [];
    readonly answered = new Set<string>();
    private readonly scheduler: fc.Scheduler;
    private readonly behaviorOf: (eventId: string) => Behavior;

    constructor(name: string, scheduler: fc.Scheduler, behaviorOf: (eventId: string) => Behavior) {
        this.databaseName = name;
        this.scheduler = scheduler;
        this.behaviorOf = behaviorOf;
    }

    get value(): string | undefined {
        return this.applied[this.applied.length - 1];
    }

    query<TRoot extends {}, TShape>(event: DbPluginQueryEvent<TRoot, TShape>, done: PluginEventCallbackResult<ITranslatedValue<TShape>>): void {
        done(PluginEventResult.error(event.id, new Error('not read in these tests')));
    }

    bulkPersist(event: DbPluginBulkPersistEvent, done: PluginEventCallbackPartialResult<BulkPersistResult>): void {
        const behavior = this.behaviorOf(event.id);
        void this.scheduler.schedule(Promise.resolve(), `${this.databaseName} answers ${event.id}`).then(() => {
            if (behavior !== 'fail') {
                this.applied.push(event.id);
            }
            this.answered.add(event.id);
            done(behavior === 'ok' || behavior === 'okTwice'
                ? PluginEventResult.success(event.id, event.operation.toResult())
                : PluginEventResult.error(event.id, new Error(`${this.databaseName} refused ${event.id}`)));
            if (behavior === 'okTwice') {
                done(PluginEventResult.error(event.id, new Error('a second answer')));
            }
        });
    }

    destroy(event: DbPluginEvent, done: PluginEventCallbackResult<never>): void {
        done(PluginEventResult.success(event.id));
    }
}

const rowSchema = s.define('schedulerRow', {
    id: s.string().key(),
    title: s.string(),
}).compile();

const persistEvent = (id: string): DbPluginBulkPersistEvent => {
    const operation = new BulkPersistChanges();
    operation.resolve<InferRoot<typeof rowSchema>>(rowSchema.id).updates.push({ entity: { id: 'row', title: id }, changeType: 'markedDirty', delta: {} });
    return {
        id,
        schemas: new SchemaCollection().set(rowSchema.id, rowSchema),
        source: 'test',
        action: 'persist',
        operation,
    };
};

type Answer = { readonly id: string; readonly ok: boolean; readonly settledMirrors: number; readonly appliedMirrors: number };

const persistAll = (engine: PluginSyncEngine, mirrors: readonly ScheduledPlugin[], ids: readonly string[]): Promise<Answer[]> =>
    Promise.all(ids.map(id => new Promise<Answer>(resolve => engine.bulkPersist(persistEvent(id), result => resolve({
        id,
        ok: result.ok === Result.SUCCESS,
        settledMirrors: mirrors.filter(mirror => mirror.answered.has(id)).length,
        appliedMirrors: mirrors.filter(mirror => mirror.applied.includes(id)).length,
    })))));

const settleThen = async (release: () => Promise<void>): Promise<void> => {
    await release();
    await new Promise(resolve => setImmediate(resolve));
};

const freeScheduler = () => fc.scheduler({ act: settleThen });

const EVENTS: readonly string[] = ['e1', 'e2'];
const MIRRORS = [0, 1];
const behaviorArbitrary = fc.constantFrom('ok' as const, 'fail' as const, 'applyThenFail' as const, 'okTwice' as const);

const behaviorFor = (behaviors: readonly Behavior[], mirror: number, id: string): Behavior => behaviors[mirror * EVENTS.length + EVENTS.indexOf(id)] ?? 'ok';

const failedFor = (behaviors: readonly Behavior[], id: string): boolean =>
    MIRRORS.some(mirror => ['fail', 'applyThenFail'].includes(behaviorFor(behaviors, mirror, id)));

describe('PluginSyncEngine under every delivery order', () => {
    it('answers an after-all save only once every mirror has settled it, and in surface mode only once every mirror applied it', async () => {
        await fc.assert(fc.asyncProperty(
            freeScheduler(),
            fc.constantFrom<MirrorFailureMode>('surface', 'swallow'),
            fc.array(behaviorArbitrary, { minLength: 4, maxLength: 4 }),
            async (scheduler, mirrorFailureMode, behaviors) => {
                const source = new ScheduledPlugin('source', scheduler, () => 'ok');
                const mirrors = MIRRORS.map(index => new ScheduledPlugin(`mirror${index}`, scheduler, id => behaviorFor(behaviors, index, id)));
                const engine = new PluginSyncEngine({ source, mirrorPlugins: mirrors, persistAckMode: 'after-all', mirrorFailureMode, pluginCallTimeoutMs: 0 });

                const answers = persistAll(engine, mirrors, EVENTS);
                await scheduler.waitAll();

                for (const answer of await answers) {
                    expect(answer.ok).toBe(mirrorFailureMode === 'swallow' || !failedFor(behaviors, answer.id));
                    expect(answer.settledMirrors).toBe(mirrors.length);
                    expect(mirrorFailureMode === 'surface' && answer.ok ? answer.appliedMirrors : mirrors.length).toBe(mirrors.length);
                }
            },
        ));
    });

    it('answers an after-source save before any mirror has settled it', async () => {
        await fc.assert(fc.asyncProperty(freeScheduler(), async scheduler => {
            const source = new ScheduledPlugin('source', scheduler, () => 'ok');
            const mirror = new ScheduledPlugin('mirror', scheduler, () => 'ok');
            const engine = new PluginSyncEngine({ source, mirrorPlugins: [mirror], persistAckMode: 'after-source', pluginCallTimeoutMs: 0 });

            const answers = persistAll(engine, [mirror], EVENTS);
            await scheduler.waitAll();

            expect((await answers).map(answer => [answer.ok, answer.settledMirrors])).toEqual([[true, 0], [true, 0]]);
        }));
    });

    it('leaves each mirror on the same value as the source after two overlapping saves of one row', async () => {
        await fc.assert(fc.asyncProperty(freeScheduler(), async scheduler => {
            const source = new ScheduledPlugin('source', scheduler, () => 'ok');
            const mirror = new ScheduledPlugin('mirror', scheduler, () => 'ok');
            const engine = new PluginSyncEngine({ source, mirrorPlugins: [mirror], persistAckMode: 'after-all', pluginCallTimeoutMs: 0 });

            const answers = persistAll(engine, [mirror], EVENTS);
            await scheduler.waitAll();
            await answers;

            expect(mirror.value).toBe(source.value);
        }));
    });
});
