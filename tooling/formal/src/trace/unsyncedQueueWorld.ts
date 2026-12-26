import { s } from "@routier/core/schema";
import { uuid } from "@routier/core/utilities";
import { MemoryPlugin } from "@routier/memory-plugin";
import {
    UnsyncedQueue,
    type QueuedChangeKind,
    type UnsyncedFlushUnit,
    type UnsyncedQueueRow,
    type UnsyncedQueueStep,
} from "../../../../plugins/replication/src/UnsyncedQueue";
import { decodeOpIds } from "../../../../plugins/replication/src/supersededOpIds";
import { tla, type TlaValue } from "./tlaValue";

export const ENTITIES = ["e1", "e2", "e3"] as const;
export const ABSENT = -1;

export type Entity = (typeof ENTITIES)[number];
export type EntityValues = Readonly<Record<Entity, number>>;

export type QueueOp =
    | { readonly op: "write"; readonly entity: number; readonly kind: QueuedChangeKind }
    | { readonly op: "deliver" | "deliverDup" | "dropRequest"; readonly pick: number }
    | { readonly op: "flush" | "reject" | "dropResponse" | "timeout" | "settle" | "revalidate" | "revive" };

type SentUnit = { readonly ent: Entity; readonly kind: QueuedChangeKind; readonly opId: string; readonly covers: readonly string[]; readonly value: number };
type Message = { readonly req: number; readonly units: readonly SentUnit[] };
type Flight = { readonly req: number; readonly rows: UnsyncedQueueRow[] };
type Response = "none" | "ok" | "fail" | "rejected";
type Item = { readonly id: Entity; readonly v: number };

const COLLECTION = "items";

const itemSchema = s
    .define(COLLECTION, {
        id: s.string().key().identity(),
        v: s.number(),
    })
    .compile();

const isEntity = (value: string): value is Entity => ENTITIES.some(entity => entity === value);

const entityOfIds = (recordIds: string): Entity => {
    const match = /^\["(e\d)"\]$/.exec(recordIds);
    const id = match?.[1] ?? "";
    if (!isEntity(id)) {
        throw new Error(`unexpected record ids ${recordIds}`);
    }
    return id;
};

const itemOf = (entity: UnsyncedFlushUnit["entity"]): Item => {
    if (typeof entity !== "object" || entity === null || !("id" in entity) || !("v" in entity)) {
        throw new Error(`unexpected entity ${JSON.stringify(entity)}`);
    }
    const { id, v } = entity;
    if (typeof id !== "string" || !isEntity(id) || typeof v !== "number") {
        throw new Error(`unexpected entity ${JSON.stringify(entity)}`);
    }
    return { id, v };
};

const valuesOf = (values: Map<Entity, number>): TlaValue =>
    tla.record(Object.fromEntries(ENTITIES.map(entity => [entity, tla.int(values.get(entity) ?? ABSENT)])));

const kindOf = (row: UnsyncedQueueRow): QueuedChangeKind =>
    row.changeKind === "update" || row.changeKind === "remove" ? row.changeKind : "add";

export class UnsyncedQueueWorld {
    private readonly start: EntityValues;
    private readonly allowStale: boolean;
    private readonly queue: UnsyncedQueue;
    private readonly local: Map<Entity, number>;
    private readonly server: Map<Entity, number>;
    private readonly seen = new Set<string>();
    private readonly modelSeqs = new Map<number, number>();
    private readonly opSeqs = new Map<string, number>();
    private readonly events: TlaValue[] = [];
    private net: Message[] = [];
    private flight: Flight | null = null;
    private response: Response = "none";
    private requests = 0;
    private rows: UnsyncedQueueRow[] = [];
    private writing: { readonly ent: Entity; readonly kind: QueuedChangeKind } | null = null;

    constructor(start: EntityValues, allowStale: boolean) {
        this.start = start;
        this.allowStale = allowStale;
        this.local = new Map(ENTITIES.map(entity => [entity, start[entity]]));
        this.server = new Map(ENTITIES.map(entity => [entity, start[entity]]));
        this.queue = new UnsyncedQueue(new MemoryPlugin(`trace-${uuid(8)}`), (step, rows) => this.observe(step, rows));
    }

    trace(): TlaValue {
        return tla.record({ start: valuesOf(new Map(ENTITIES.map(entity => [entity, this.start[entity]]))), steps: tla.seq(this.events) });
    }

    serverValue(entity: Entity): number {
        return this.server.get(entity) ?? ABSENT;
    }

    localValue(entity: Entity): number {
        return this.local.get(entity) ?? ABSENT;
    }

    pendingCount(): Promise<number> {
        return this.queue.getPendingCount();
    }

    async run(ops: readonly QueueOp[]): Promise<void> {
        for (const op of ops) {
            await this.apply(op);
        }
    }

    async drain(): Promise<void> {
        for (let round = 0; round < 20 && (this.flight !== null || (await this.pendingCount()) > 0); round++) {
            await this.apply({ op: "flush" });
            while (this.net.length > 0) {
                await this.apply({ op: "deliver", pick: 0 });
            }
            await this.apply({ op: "settle" });
        }
        await this.apply({ op: "revalidate" });
    }

    private apply(op: QueueOp): Promise<void> {
        switch (op.op) {
            case "write":
                return this.write(ENTITIES[op.entity % ENTITIES.length] ?? "e1", op.kind);
            case "flush":
                return this.flush();
            case "deliver":
            case "deliverDup":
            case "dropRequest":
                return Promise.resolve(this.network(op.op, op.pick));
            case "reject":
                return Promise.resolve(this.reject());
            case "dropResponse":
                return Promise.resolve(this.answerFailed("DropResponse", "ok"));
            case "timeout":
                return Promise.resolve(this.allowStale ? this.answerFailed("Timeout", "none") : undefined);
            case "settle":
                return this.settle();
            case "revalidate":
                return this.revalidate();
            case "revive":
                return this.revive();
        }
    }

    private observe(step: UnsyncedQueueStep, rows: UnsyncedQueueRow[]): void {
        this.rows = rows;
        const writing = this.writing;
        const params: Record<string, TlaValue> = step === "Enqueue" && writing !== null ? { ent: tla.str(writing.ent), kind: tla.str(writing.kind) } : {};
        this.record(step, params);
    }

    private record(action: string, params: Readonly<Record<string, TlaValue>>): void {
        this.events.push(tla.record({
            action: tla.str(action),
            ...params,
            rows: tla.set(this.rows.map(row => this.rowValue(row))),
            local: valuesOf(this.local),
            server: valuesOf(this.server),
        }));
    }

    private modelSeq(seq: number | undefined): number {
        if (seq === undefined) {
            throw new Error("a queued row has no seq");
        }
        const known = this.modelSeqs.get(seq);
        if (known !== undefined) {
            return known;
        }
        const next = this.modelSeqs.size + 1;
        this.modelSeqs.set(seq, next);
        return next;
    }

    private opSeq(opId: string): number {
        const seq = this.opSeqs.get(opId);
        if (seq === undefined) {
            throw new Error(`a superseded opId ${opId} belongs to no row seen`);
        }
        return seq;
    }

    private coversValue(opIds: readonly string[]): TlaValue {
        return tla.set(opIds.map(opId => tla.int(this.opSeq(opId))));
    }

    private rowValue(row: UnsyncedQueueRow): TlaValue {
        const seq = this.modelSeq(row.seq);
        this.opSeqs.set(row.opId ?? "", seq);
        return tla.record({
            ent: tla.str(entityOfIds(row.recordIds)),
            kind: tla.str(kindOf(row)),
            seq: tla.int(seq),
            dead: tla.bool(row.status === "dead"),
            covers: this.coversValue(decodeOpIds(row.supersededOpIds)),
        });
    }

    private async write(ent: Entity, kind: QueuedChangeKind): Promise<void> {
        const current = this.localValue(ent);
        if ((kind === "add") !== (current === ABSENT)) {
            return;
        }
        const value = this.modelSeqs.size + 1;
        this.local.set(ent, kind === "remove" ? ABSENT : value);
        this.writing = { ent, kind };
        await this.queue.addMany(itemSchema, [{ kind, entity: { id: ent, v: kind === "remove" ? current : value } }]);
        this.writing = null;
    }

    private async flush(): Promise<void> {
        if (this.flight !== null || (await this.pendingCount()) === 0) {
            return;
        }
        const payload = await this.queue.getUnsyncedEntitiesForFlush(COLLECTION);
        const req = ++this.requests;
        const units = payload.units.map(unit => this.sentUnit(unit, payload.rows));
        this.net.push({ req, units });
        this.flight = { req, rows: payload.rows };
        this.response = "none";
        this.record("FlushRead", {
            units: tla.set(units.map(unit => tla.record({
                ent: tla.str(unit.ent),
                kind: tla.str(unit.kind),
                op: tla.int(this.modelSeq(payload.rows.find(row => row.opId === unit.opId)?.seq)),
                covers: this.coversValue(unit.covers),
            }))),
        });
    }

    private sentUnit(unit: UnsyncedFlushUnit, rows: readonly UnsyncedQueueRow[]): SentUnit {
        const item = itemOf(unit.entity);
        const opId = unit.opId ?? "";
        if (!rows.some(row => row.opId === opId)) {
            throw new Error(`the unit for ${item.id} carries an opId no row has`);
        }
        return { ent: item.id, kind: unit.kind, opId, covers: unit.supersededOpIds, value: item.v };
    }

    private isCurrent(message: Message): boolean {
        return this.flight !== null && this.flight.req === message.req;
    }

    private answer(message: Message, status: Response): void {
        if (this.isCurrent(message) && this.response === "none") {
            this.response = status;
        }
    }

    private deliverTo(message: Message): void {
        for (const opId of message.units.flatMap(unit => unit.covers)) {
            this.seen.add(opId);
        }
        for (const unit of message.units) {
            if (this.seen.has(unit.opId)) {
                continue;
            }
            this.seen.add(unit.opId);
            this.server.set(unit.ent, unit.kind === "remove" ? ABSENT : unit.value);
        }
    }

    private network(op: "deliver" | "deliverDup" | "dropRequest", pick: number): void {
        const message = this.net[pick % Math.max(this.net.length, 1)];
        if (message === undefined) {
            return;
        }
        if (op !== "deliverDup") {
            this.net = this.net.filter(candidate => candidate !== message);
        }
        if (op !== "dropRequest") {
            this.deliverTo(message);
        }
        this.answer(message, op === "dropRequest" ? "fail" : "ok");
        this.record(op === "deliver" ? "Deliver" : op === "deliverDup" ? "DeliverDup" : "DropRequest", { req: tla.int(message.req) });
    }

    private reject(): void {
        const message = this.net.find(candidate => this.isCurrent(candidate));
        if (message === undefined || this.response !== "none") {
            return;
        }
        this.net = this.net.filter(candidate => candidate !== message);
        this.response = "rejected";
        this.record("Reject", { req: tla.int(message.req) });
    }

    private answerFailed(action: "DropResponse" | "Timeout", from: Response): void {
        if (this.flight === null || this.response !== from) {
            return;
        }
        this.response = "fail";
        this.record(action, {});
    }

    private async settle(): Promise<void> {
        const flight = this.flight;
        if (flight === null || this.response === "none") {
            return;
        }
        const response = this.response;
        this.flight = null;
        this.response = "none";
        if (response === "ok") {
            await this.queue.removeRows(flight.rows);
        } else if (response === "fail") {
            await this.queue.recordFailedAttempt(flight.rows);
        } else {
            await this.queue.deadLetter(flight.rows);
        }
    }

    private async revalidate(): Promise<void> {
        const shielded = await this.queue.getUnsyncedIdKeys(COLLECTION);
        for (const entity of ENTITIES) {
            if (!shielded.has(JSON.stringify([entity]))) {
                this.local.set(entity, this.serverValue(entity));
            }
        }
        this.record("Revalidate", {});
    }

    private async revive(): Promise<void> {
        const dead = await this.queue.getDeadLetters();
        if (dead.length === 0) {
            return;
        }
        await this.queue.revive(dead);
        const revived = new Set(dead.map(row => row.recordIds));
        const { units } = await this.queue.getUnsyncedEntitiesForFlush(COLLECTION);
        for (const unit of units.filter(candidate => candidate.rows.some(row => revived.has(row.recordIds)))) {
            const item = itemOf(unit.entity);
            this.local.set(item.id, unit.kind === "remove" ? ABSENT : item.v);
        }
        this.record("ShowRevived", {});
    }
}
