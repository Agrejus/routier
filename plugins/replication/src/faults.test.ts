import { afterAll, afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals';
import fc from 'fast-check';
import { Result } from '@routier/core/results';
import { uuid } from '@routier/core/utilities';
import { MemoryPlugin } from '@routier/memory-plugin';
import { startSyncServer, type SyncServer } from '@routier/sync-server';
import { HttpSwrDbPlugin } from './HttpSwrDbPlugin';
import { destroyEvent, persistPlugin, queryPlugin, readQueueRows, type PersistChangeSet } from './__tests__/httpTestKit';

const FAULTS = ['deliver', 'drop', 'lose-ack', 'duplicate', 'delay'] as const;

type Fault = (typeof FAULTS)[number];
type Row = { id: string; name: string };
type Op =
    | { readonly op: 'add' }
    | { readonly op: 'update' | 'remove'; readonly pick: number }
    | { readonly op: 'sync' | 'read' | 'readWhileSyncing' };

const COLLECTION = 'swrHardening';
const RUNS = fc.readConfigureGlobal().numRuns ?? 100;
const realFetch = globalThis.fetch;

const byId = (left: Row, right: Row) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const noFaults = (): Record<Fault, number> => ({ deliver: 0, drop: 0, 'lose-ack': 0, duplicate: 0, delay: 0 });

class FaultyNetwork {
    readonly stats = noFaults();
    private faults: Fault[] = [];
    private held: Array<() => Promise<Response>> = [];
    private holding = false;

    plan(faults: readonly Fault[]): void {
        this.faults = [...faults];
    }

    heal(): void {
        this.faults = [];
    }

    holdNextRequest(): void {
        this.faults = ['drop'];
        this.holding = true;
    }

    async deliverHeld(): Promise<void> {
        for (const send of this.held.splice(0)) {
            await send();
        }
    }

    async fetch(input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]): Promise<Response> {
        const fault = this.faults.shift() ?? 'deliver';
        this.stats[fault]++;
        const send = () => realFetch(input, init);

        if (fault === 'drop') {
            if (this.holding) {
                this.holding = false;
                this.held.push(() => realFetch(input, { ...init, signal: null }));
            }
            throw new TypeError('fetch failed');
        }
        if (fault === 'lose-ack') {
            await send();
            throw new TypeError('fetch failed');
        }
        if (fault === 'duplicate') {
            const first = await send();
            await send();
            return first;
        }
        if (fault === 'delay') {
            await pause(15);
        }
        return send();
    }
}

describe('replication under injected network faults against the sync server', () => {
    let server: SyncServer;
    let network: FaultyNetwork;
    const plugins: HttpSwrDbPlugin[] = [];

    beforeAll(async () => {
        server = await startSyncServer();
    });

    afterAll(async () => {
        await server.stop();
    });

    const closeAll = () => Promise.all(plugins.splice(0).map((plugin) => new Promise<void>((resolve) => plugin.destroy(destroyEvent(), () => resolve()))));

    afterEach(async () => {
        await closeAll();
        jest.restoreAllMocks();
    });

    const open = () => {
        server.admin.reset();
        network = new FaultyNetwork();
        jest.spyOn(globalThis, 'fetch').mockImplementation((input, init) => network.fetch(input, init));
        const swrStore = new MemoryPlugin(`swr-${uuid(8)}`);
        const queueStore = new MemoryPlugin(`queue-${uuid(8)}`);
        let reads = 0;
        const plugin = new HttpSwrDbPlugin(swrStore, {
            getUrl: (collection) => server.url(collection),
            unsyncedQueueStore: queueStore,
            autoSync: false,
            postOnPersist: false,
            maxAgeMs: 0,
            minRequestIntervalMs: 0,
            conditionalRevalidation: false,
            onError: (error) => (error.operation === 'read' ? error.useCached() : error.defer()),
            onEvent: (event) => {
                reads += event.type === 'read' ? 1 : 0;
            },
        });
        plugins.push(plugin);

        const revalidate = async () => {
            const before = reads;
            await queryPlugin(plugin);
            for (let wait = 0; wait < 200 && reads === before; wait++) {
                await pause(5);
            }
        };

        const drain = async () => {
            network.heal();
            for (let round = 0; round < 20 && (await plugin.pendingCount()) > 0; round++) {
                await plugin.syncNow();
            }
            await revalidate();
        };

        return { plugin, swrStore, queueStore, revalidate, drain };
    };

    const save = async (plugin: HttpSwrDbPlugin, changes: PersistChangeSet) => {
        const { result } = await persistPlugin(plugin, changes, undefined, 0);
        expect(result).toEqual(expect.objectContaining({ ok: Result.SUCCESS }));
    };

    const opArbitrary: fc.Arbitrary<Op> = fc.oneof(
        { arbitrary: fc.constant<Op>({ op: 'add' }), weight: 3 },
        { arbitrary: fc.tuple(fc.constantFrom('update' as const, 'remove' as const), fc.nat(9)).map(([op, pick]): Op => ({ op, pick })), weight: 3 },
        { arbitrary: fc.constantFrom('sync' as const, 'read' as const, 'readWhileSyncing' as const).map((op): Op => ({ op })), weight: 3 },
    );

    type World = ReturnType<typeof open>;
    type Expected = { readonly rows: Map<string, Row>; readonly removed: Set<string> };

    const write = async (world: World, expected: Expected, step: Op, index: number) => {
        const live = [...expected.rows.values()].sort(byId);
        const target = 'pick' in step ? live[step.pick % Math.max(live.length, 1)] : undefined;
        if (step.op === 'add') {
            const row = { id: `r${index}`, name: 'added' };
            await save(world.plugin, { adds: [row] });
            expected.rows.set(row.id, row);
        } else if (step.op === 'update' && target !== undefined) {
            const row = { id: target.id, name: `edit${index}` };
            await save(world.plugin, { updates: [row] });
            expected.rows.set(row.id, row);
        } else if (step.op === 'remove' && target !== undefined) {
            await save(world.plugin, { removes: [target] });
            expected.rows.delete(target.id);
            expected.removed.add(target.id);
        }
    };

    const apply = async (world: World, expected: Expected, step: Op, index: number) => {
        if (step.op === 'sync') {
            await world.plugin.syncNow();
        } else if (step.op === 'read') {
            await world.revalidate();
        } else if (step.op === 'readWhileSyncing') {
            await Promise.all([world.revalidate(), world.plugin.syncNow()]);
        } else {
            await write(world, expected, step, index);
        }
    };

    const expectPendingVisible = async (world: World, expected: Expected) => {
        const pending = new Set((await readQueueRows(world.queueStore)).filter((row) => row.status !== 'dead').map((row) => row.recordIds));
        const isPending = (id: string) => pending.has(JSON.stringify([id]));
        const local = await queryPlugin(world.swrStore);
        const gone = [...expected.removed].filter((id) => isPending(id) && !expected.rows.has(id));

        expect(local).toEqual(expect.arrayContaining([...expected.rows.values()].filter((row) => isPending(row.id))));
        gone.forEach((id) => expect(local).not.toEqual(expect.arrayContaining([expect.objectContaining({ id })])));
    };

    const faultArbitrary = fc.array(fc.constantFrom<Fault>('deliver', 'deliver', 'drop', 'lose-ack', 'duplicate', 'delay'), { maxLength: 40 });

    it('converges with no lost or resurrected rows whatever the network drops, duplicates or delays', async () => {
        const seen = noFaults();

        await fc.assert(fc.asyncProperty(fc.array(opArbitrary, { maxLength: 25 }), faultArbitrary, async (ops, faults) => {
            const world = open();
            const { swrStore, queueStore, drain } = world;
            network.plan(faults);
            const expected: Expected = { rows: new Map(), removed: new Set() };

            for (const [index, step] of ops.entries()) {
                await apply(world, expected, step, index);
                await expectPendingVisible(world, expected);
            }
            await drain();
            FAULTS.forEach((fault) => {
                seen[fault] += network.stats[fault];
            });
            const want = [...expected.rows.values()].sort(byId);
            const local = await queryPlugin(swrStore);
            const queued = await readQueueRows(queueStore);
            await closeAll();

            expect(server.admin.rows(COLLECTION)).toEqual(want);
            expect([local.length, queued.length]).toEqual([want.length, 0]);
            expect(local).toEqual(expect.arrayContaining(want));
        }));

        expect([seen.drop, seen['lose-ack'], seen.duplicate, seen.delay].every((count) => count > 0)).toBe(true);
    }, 60000 + RUNS * 300);

    it.failing('keeps a newer edit when a timed-out request for an older one reaches the server late', async () => {
        const { plugin, swrStore, drain } = open();
        await save(plugin, { adds: [{ id: 'x', name: 'first' }] });
        await plugin.syncNow();
        await save(plugin, { updates: [{ id: 'x', name: 'older' }] });
        network.holdNextRequest();
        await plugin.syncNow();
        await save(plugin, { updates: [{ id: 'x', name: 'newer' }] });
        await plugin.syncNow();

        await network.deliverHeld();
        await drain();

        expect([server.admin.rows(COLLECTION), await queryPlugin(swrStore)]).toEqual([[{ id: 'x', name: 'newer' }], [{ id: 'x', name: 'newer' }]]);
    });
});
