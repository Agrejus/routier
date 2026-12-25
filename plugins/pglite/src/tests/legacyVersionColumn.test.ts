import { describe, expect, it } from '@jest/globals';
import { PGlite } from '@electric-sql/pglite';
import { ConcurrencyDbPlugin, IDbPlugin, OptimisticConcurrencyError, uuidv4 } from '@routier/core';
import { s } from '@routier/core/schema';
import { DataStore } from '@routier/datastore';
import { VersionColumnTypeError } from '@routier/sql-plugin-core';
import { pgliteDbPlugin } from '../shared';
import { whenPGliteCanRun } from './vmModules';

const accounts = s.define('occ_pg_legacy_accounts', {
    id: s.string().key(),
    balance: s.number(),
}).compile();

class AccountStore extends DataStore {
    constructor(plugin: IDbPlugin) {
        super(plugin);
    }

    accounts = this.collection(accounts).proxy().create();
}

const MIGRATION = 'ALTER TABLE "occ_pg_legacy_accounts" ALTER COLUMN "__version" TYPE TEXT USING "__version"::text;';

const TOKEN = /^[A-Za-z0-9_-]{21}$/;

const openDatabase = async (versionType: string | null) => {
    const database = await PGlite.create(`memory://${uuidv4()}`);

    if (versionType != null) {
        await database.exec(`CREATE TABLE "occ_pg_legacy_accounts" ("id" TEXT PRIMARY KEY, "balance" DOUBLE PRECISION, "__version" ${versionType})`);
        await database.query('INSERT INTO "occ_pg_legacy_accounts" ("id", "balance", "__version") VALUES ($1, $2, $3)', ['a', 100, 3]);
    }

    const plugin = pgliteDbPlugin(`legacy-${uuidv4()}`, database);
    const open = () => new AccountStore(new ConcurrencyDbPlugin(plugin));

    return { database, open };
};

const readA = (store: AccountStore) => store.accounts.firstAsync(([x, p]) => x.id === p.id, { id: 'a' });

const storedRow = async (database: PGlite) => {
    const { rows } = await database.query<{ balance: number; version: string; kind: string }>(
        'SELECT "balance" AS balance, "__version"::text AS version, pg_typeof("__version")::text AS kind FROM "occ_pg_legacy_accounts" WHERE "id" = $1',
        ['a']
    );
    return rows[0];
};

whenPGliteCanRun('pglite: a numeric __version column from an earlier release (defect #81)', () => {
    describe('pglite: a numeric __version column from an earlier release (defect #81)', () => {
        it('refuses the save with the ALTER that converts the column, and writes nothing', async () => {
            const { database, open } = await openDatabase('DOUBLE PRECISION');
            const store = open();
            const row = await readA(store);
            row.balance = 90;

            const error = await store.saveChangesAsync().then((): null => null, (failure: Error) => failure);

            expect(error).toBeInstanceOf(VersionColumnTypeError);
            expect(error?.message).toContain(MIGRATION);
            expect(await storedRow(database)).toEqual({ balance: 100, version: '3', kind: 'double precision' });
        });

        it('names the table, the column type and the migration on the error', async () => {
            const { open } = await openDatabase('INTEGER');
            const store = open();
            await store.accounts.addAsync({ id: 'b', balance: 1 });

            const error = await store.saveChangesAsync().then((): null => null, (failure: Error) => failure);

            expect(error).toMatchObject({ name: 'VersionColumnTypeError', table: 'occ_pg_legacy_accounts', columnType: 'integer', migration: MIGRATION });
        });

        it('accepts a checked write from the old version once the ALTER has run', async () => {
            const { database, open } = await openDatabase('DOUBLE PRECISION');
            await database.exec(MIGRATION);
            const store = open();
            const row = await readA(store);

            row.balance = 90;
            await store.saveChangesAsync();

            const stored = await storedRow(database);
            expect(stored?.balance).toBe(90);
            expect(stored?.version).toMatch(TOKEN);
        });

        it('refuses a stale write from the old version once the ALTER has run', async () => {
            const { database, open } = await openDatabase('DOUBLE PRECISION');
            await database.exec(MIGRATION);
            const [winner, stale] = [open(), open()];
            const [won, lost] = [await readA(winner), await readA(stale)];

            won.balance = 90;
            await winner.saveChangesAsync();
            lost.balance = 110;

            await expect(stale.saveChangesAsync()).rejects.toThrow(OptimisticConcurrencyError);
            expect((await storedRow(database))?.balance).toBe(90);
        });

        it('accepts a column the user already made a varchar', async () => {
            const { database, open } = await openDatabase('VARCHAR(64)');
            const store = open();
            const row = await readA(store);

            row.balance = 90;
            await store.saveChangesAsync();

            expect((await storedRow(database))?.balance).toBe(90);
        });

        it('creates the __version column of a new table as text', async () => {
            const { database, open } = await openDatabase(null);
            const store = open();
            await store.accounts.addAsync({ id: 'a', balance: 1 });
            await store.saveChangesAsync();

            expect(await storedRow(database)).toEqual({ balance: 1, version: expect.stringMatching(TOKEN), kind: 'text' });
        });
    });
});
