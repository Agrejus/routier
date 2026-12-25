import { MysqlServer, startMysql } from '../servers';
import { afterAll, afterEach, beforeAll, describe, expect, it } from '@jest/globals';
import { createConnection } from 'mysql2/promise';
import { s } from '@routier/core/schema';
import { ConcurrencyDbPlugin, IDbPlugin, OptimisticConcurrencyError } from '@routier/core';
import { DataStore } from '@routier/datastore';
import { MysqlDbPlugin } from '@routier/mysql-plugin';
import { VersionColumnTypeError } from '@routier/sql-plugin-core';

const shouldRun = process.env.E2E_CONTAINERS === '1';

const suite = shouldRun ? describe : describe.skip;

const accounts = s.define('e2e_my_legacy_accounts', {
    id: s.string().key(),
    balance: s.number(),
}).compile();

class AccountStore extends DataStore {
    constructor(plugin: IDbPlugin) {
        super(plugin);
    }

    accounts = this.collection(accounts).proxy().create();
}

const MIGRATION = 'ALTER TABLE `e2e_my_legacy_accounts` MODIFY `__version` VARCHAR(255) NULL;';

const TOKEN = /^[A-Za-z0-9_-]{21}$/;

suite('MySQL: a numeric __version column from an earlier release (defect #81)', () => {
    let server: MysqlServer;
    const opened: DataStore[] = [];

    const config = (database: string) => ({
        host: server.getHost(),
        port: server.getPort(),
        database,
        user: 'root',
        password: server.getRootPassword(),
    });

    const sql = async (database: string, statement: string, params: (string | number)[] = []) => {
        const connection = await createConnection(config(database));
        try {
            const [rows] = await connection.query(statement, params);
            return rows;
        } finally {
            await connection.end();
        }
    };

    const legacyDatabase = async (versionType: string): Promise<string> => {
        const database = await server.createDatabase();
        await sql(database, `CREATE TABLE \`e2e_my_legacy_accounts\` (\`id\` VARCHAR(255) PRIMARY KEY, \`balance\` DOUBLE, \`__version\` ${versionType})`);
        await sql(database, 'INSERT INTO `e2e_my_legacy_accounts` (`id`, `balance`, `__version`) VALUES (?, ?, ?)', ['a', 100, 3]);
        return database;
    };

    const open = (database: string) => {
        const store = new AccountStore(new ConcurrencyDbPlugin(new MysqlDbPlugin(config(database))));
        opened.push(store);
        return store;
    };

    const globalSqlMode = async (database: string): Promise<string> => {
        const rows = await sql(database, 'SELECT @@GLOBAL.sql_mode AS mode');
        const row = Array.isArray(rows) ? rows[0] : undefined;

        if (typeof row === 'object' && row !== null && 'mode' in row && typeof row.mode === 'string') {
            return row.mode;
        }

        throw new Error('MySQL did not report its global sql_mode');
    };

    const storedRow = async (database: string) =>
        sql(database, 'SELECT `balance`, CAST(`__version` AS CHAR) AS version FROM `e2e_my_legacy_accounts` WHERE `id` = ?', ['a']);

    const readA = (store: AccountStore) => store.accounts.firstAsync(([x, p]) => x.id === p.id, { id: 'a' });

    beforeAll(async () => {
        server = await startMysql();
    }, 180_000);

    afterEach(async () => {
        for (const store of opened.splice(0)) {
            await store.destroyAsync().catch(() => undefined);
        }
    });

    afterAll(async () => {
        await server?.stop();
    });

    it('refuses the save with the MODIFY that converts the column, and writes nothing', async () => {
        const database = await legacyDatabase('DOUBLE');
        const store = open(database);
        const row = await readA(store);
        row.balance = 90;

        const error = await store.saveChangesAsync().then((): null => null, (failure: Error) => failure);

        expect(error).toBeInstanceOf(VersionColumnTypeError);
        expect(error?.message).toContain(MIGRATION);
        expect(await storedRow(database)).toEqual([{ balance: 100, version: '3' }]);
    });

    it('refuses the save in non-strict mode instead of storing 0', async () => {
        const database = await legacyDatabase('DOUBLE');
        const mode = await globalSqlMode(database);
        await sql(database, "SET GLOBAL sql_mode = ''");

        try {
            const store = open(database);
            const row = await readA(store);
            row.balance = 90;

            await expect(store.saveChangesAsync()).rejects.toThrow(VersionColumnTypeError);
            expect(await storedRow(database)).toEqual([{ balance: 100, version: '3' }]);
        } finally {
            await sql(database, 'SET GLOBAL sql_mode = ?', [mode]);
        }
    });

    it('accepts a checked write from the old version once the MODIFY has run', async () => {
        const database = await legacyDatabase('DOUBLE');
        await sql(database, MIGRATION);
        const store = open(database);
        const row = await readA(store);

        row.balance = 90;
        await store.saveChangesAsync();

        expect(await storedRow(database)).toEqual([{ balance: 90, version: expect.stringMatching(TOKEN) }]);
    });

    it('refuses a stale write from the old version once the MODIFY has run', async () => {
        const database = await legacyDatabase('INT');
        await sql(database, MIGRATION);
        const [winner, stale] = [open(database), open(database)];
        const [won, lost] = [await readA(winner), await readA(stale)];

        won.balance = 90;
        await winner.saveChangesAsync();
        lost.balance = 110;

        await expect(stale.saveChangesAsync()).rejects.toThrow(OptimisticConcurrencyError);
        expect(await storedRow(database)).toEqual([{ balance: 90, version: expect.stringMatching(TOKEN) }]);
    });

    it('creates the __version column of a new table as VARCHAR(255)', async () => {
        const database = await server.createDatabase();
        const store = open(database);
        await store.accounts.addAsync({ id: 'a', balance: 1 });
        await store.saveChangesAsync();

        expect(await sql(database, "SELECT DATA_TYPE AS type, CHARACTER_MAXIMUM_LENGTH AS length FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'e2e_my_legacy_accounts' AND COLUMN_NAME = '__version'"))
            .toEqual([{ type: 'varchar', length: 255 }]);
    });
});
