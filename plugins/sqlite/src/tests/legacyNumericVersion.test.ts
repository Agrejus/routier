import { afterAll, describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ConcurrencyDbPlugin, IDbPlugin, OptimisticConcurrencyError, uuidv4 } from '@routier/core';
import { s } from '@routier/core/schema';
import { DataStore } from '@routier/datastore';
import { SqliteDbPlugin } from '../index';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'routier-sqlite-legacy-version-'));

afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
});

const accounts = s.define('occ_legacy_accounts', {
    id: s.string().key(),
    balance: s.number(),
}).compile();

class AccountStore extends DataStore {
    constructor(plugin: IDbPlugin) {
        super(plugin);
    }

    accounts = this.collection(accounts).proxy().create();
}

const newFile = () => path.join(root, `${uuidv4()}.sqlite`);

const legacyDatabase = (): string => {
    const file = newFile();
    const database = new DatabaseSync(file);
    database.exec('CREATE TABLE "occ_legacy_accounts" ("id" TEXT PRIMARY KEY, "balance" REAL, "__version" REAL)');
    database.prepare('INSERT INTO "occ_legacy_accounts" ("id", "balance", "__version") VALUES (?, ?, ?)').run('a', 100, 3);
    database.close();
    return file;
};

const storedVersion = (file: string): { kind: string; value: string } => {
    const database = new DatabaseSync(file);
    const row = database.prepare('SELECT typeof("__version") AS kind, CAST("__version" AS TEXT) AS value FROM "occ_legacy_accounts" WHERE "id" = ?').get('a');
    database.close();
    return { kind: String(row?.kind), value: String(row?.value) };
};

const open = (file: string) => new AccountStore(new ConcurrencyDbPlugin(new SqliteDbPlugin(file)));

const readA = (store: AccountStore) => store.accounts.firstAsync(([x, p]) => x.id === p.id, { id: 'a' });

describe('ConcurrencyDbPlugin over a SQLite table with a numeric __version from an earlier release (defect #81)', () => {
    it('accepts a checked write made from the stored numeric version and replaces it with a token', async () => {
        const file = legacyDatabase();
        const writer = open(file);
        const row = await readA(writer);

        row.balance = 90;
        await writer.saveChangesAsync();

        expect((await readA(open(file))).balance).toBe(90);
        expect(storedVersion(file).kind).toBe('text');
        expect(storedVersion(file).value).toMatch(/^[A-Za-z0-9_-]{21}$/);
    });

    it('refuses a stale write made from the numeric version another writer already replaced', async () => {
        const file = legacyDatabase();
        const [winner, stale] = [open(file), open(file)];
        const [won, lost] = [await readA(winner), await readA(stale)];

        won.balance = 90;
        await winner.saveChangesAsync();
        lost.balance = 110;

        await expect(stale.saveChangesAsync()).rejects.toThrow(OptimisticConcurrencyError);
        expect((await readA(open(file))).balance).toBe(90);
    });

    it('keeps checking after the numeric version was replaced', async () => {
        const file = legacyDatabase();
        const [first, second] = [open(file), open(file)];
        const row = await readA(first);
        row.balance = 90;
        await first.saveChangesAsync();

        const [won, lost] = [await readA(first), await readA(second)];
        won.balance = 80;
        await first.saveChangesAsync();
        lost.balance = 70;

        await expect(second.saveChangesAsync()).rejects.toThrow(OptimisticConcurrencyError);
    });

    it('creates the __version column of a new table as TEXT', async () => {
        const file = newFile();
        const store = open(file);
        await store.accounts.addAsync({ id: 'a', balance: 1 });
        await store.saveChangesAsync();

        const database = new DatabaseSync(file);
        const columns = database.prepare('PRAGMA table_info(occ_legacy_accounts)').all();
        database.close();

        expect(columns.find(column => column.name === '__version')?.type).toBe('TEXT');
        expect(storedVersion(file)).toEqual({ kind: 'text', value: expect.stringMatching(/^[A-Za-z0-9_-]{21}$/) });
    });
});
