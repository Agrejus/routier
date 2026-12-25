import { afterEach, describe, expect, it } from '@jest/globals';
import { ConcurrencyDbPlugin } from '@routier/core';
import { s } from '@routier/core/schema';
import { DataStore } from '@routier/datastore';
import { VersionColumnTypeError } from '@routier/sql-plugin-core';
import { PostgresDbPluginBase } from '../plugin';
import { postgresVersionColumnReader, postgresVersionColumnRules } from '../versionColumn';
import type { PostgresConnection, PostgresDriver } from '../drivers/types';

const items = s.define('pg_version_items', { id: s.string().key(), name: s.string() }).compile();

class Store extends DataStore {
    items = this.collection(items).proxy().create();
}

const CATALOG = 'pg_attribute';

const fakeDriver = (columnType: string | null) => {
    const statements: string[] = [];
    const params: string[] = [];

    const connection: PostgresConnection = {
        all: async (sql, values) => {
            statements.push(sql);
            params.push(JSON.stringify(values ?? null));

            if (sql.includes(CATALOG)) {
                return columnType == null ? [] : [{ column_type: columnType }];
            }

            return sql.startsWith('INSERT') ? [{ id: values?.[0], name: values?.[1], __version: values?.[2] }] : [];
        },
        run: async sql => {
            statements.push(sql);
        },
        release: async (): Promise<void> => undefined,
    };

    const driver: PostgresDriver = {
        name: 'fake',
        databaseName: 'fake',
        connect: async () => connection,
        destroy: async (): Promise<void> => undefined,
    };

    return { driver, statements, params, connection };
};

const stores: Store[] = [];

afterEach(() => {
    for (const store of stores.splice(0)) {
        store[Symbol.dispose]();
    }
});

const storeOver = (driver: PostgresDriver, wrapped: boolean) => {
    const plugin = new PostgresDbPluginBase(driver);
    const store = new Store(wrapped ? new ConcurrencyDbPlugin(plugin) : plugin);
    stores.push(store);
    return store;
};

const addOne = async (store: Store, id: string) => {
    await store.items.addAsync({ id, name: id });
    await store.saveChangesAsync();
};

describe('postgresVersionColumnRules', () => {
    it.each(['text', 'character varying', 'character varying(64)', 'character(21)', 'character'])('accepts %s', columnType => {
        expect(postgresVersionColumnRules.isText(columnType)).toBe(true);
    });

    it.each(['double precision', 'integer', 'bigint', 'numeric(10,2)', 'real', 'uuid', 'jsonb', '', 'text[]', 'textual'])('refuses %p', columnType => {
        expect(postgresVersionColumnRules.isText(columnType)).toBe(false);
    });

    it('names the ALTER that converts the column to text', () => {
        expect(postgresVersionColumnRules.migration('accounts'))
            .toBe('ALTER TABLE "accounts" ALTER COLUMN "__version" TYPE TEXT USING "__version"::text;');
    });

    it('quotes a table name that holds a double quote', () => {
        expect(postgresVersionColumnRules.migration('we"ird'))
            .toBe('ALTER TABLE "we""ird" ALTER COLUMN "__version" TYPE TEXT USING "__version"::text;');
    });
});

describe('postgresVersionColumnReader', () => {
    it('asks the catalog for the column type of the quoted table', async () => {
        const { connection, statements, params } = fakeDriver('double precision');

        expect(await postgresVersionColumnReader(connection)('accounts')).toBe('double precision');
        expect(statements).toHaveLength(1);
        expect(statements[0]).toContain('to_regclass($1)');
        expect(params[0]).toBe(JSON.stringify(['"accounts"', '__version']));
    });

    it('answers null when the table or column does not exist', async () => {
        const { connection } = fakeDriver(null);

        expect(await postgresVersionColumnReader(connection)('accounts')).toBeNull();
    });

    it.each([[[null]], [[{}]], [[{ column_type: 3 }]], [['text']]])('answers null for a row it cannot read: %p', async rows => {
        const connection: PostgresConnection = {
            all: async () => rows,
            run: async (): Promise<void> => undefined,
            release: async (): Promise<void> => undefined,
        };

        expect(await postgresVersionColumnReader(connection)('accounts')).toBeNull();
    });
});

describe('PostgresDbPluginBase under ConcurrencyDbPlugin (defect #81)', () => {
    it('refuses a save to a numeric __version column before opening a transaction', async () => {
        const { driver, statements } = fakeDriver('double precision');

        const error = await addOne(storeOver(driver, true), 'a').then((): null => null, (failure: Error) => failure);

        expect(error).toBeInstanceOf(VersionColumnTypeError);
        expect(error?.message).toContain('ALTER TABLE "pg_version_items" ALTER COLUMN "__version" TYPE TEXT USING "__version"::text;');
        expect(statements.some(sql => sql === 'BEGIN')).toBe(false);
    });

    it('checks a text column once per plugin and then writes', async () => {
        const { driver, statements } = fakeDriver('text');
        const store = storeOver(driver, true);

        await addOne(store, 'a');
        await addOne(store, 'b');

        expect(statements.filter(sql => sql.includes(CATALOG))).toHaveLength(1);
        expect(statements.filter(sql => sql === 'COMMIT')).toHaveLength(2);
    });

    it('does not ask the catalog for a store without ConcurrencyDbPlugin', async () => {
        const { driver, statements } = fakeDriver('double precision');

        await addOne(storeOver(driver, false), 'a');

        expect(statements.some(sql => sql.includes(CATALOG))).toBe(false);
    });
});
