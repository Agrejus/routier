import { ConcurrencyDbPlugin } from '@routier/core/plugins';
import { VersionColumnGuard, VersionColumnReader } from '@routier/sql-plugin-core';
import type { PostgresConnection } from './drivers/types';

const COLUMN = ConcurrencyDbPlugin.VERSION_COLUMN;

const quote = (identifier: string): string => `"${identifier.replaceAll('"', '""')}"`;

const TEXT_TYPE = /^(text|character varying|character)(\(\d+\))?$/;

export const postgresVersionColumnRules = {
    isText: (columnType: string): boolean => TEXT_TYPE.test(columnType),
    migration: (table: string): string =>
        `ALTER TABLE ${quote(table)} ALTER COLUMN ${quote(COLUMN)} TYPE TEXT USING ${quote(COLUMN)}::text;`,
};

const COLUMN_TYPE_SQL =
    'SELECT format_type(a.atttypid, a.atttypmod) AS column_type FROM pg_attribute a ' +
    'WHERE a.attrelid = to_regclass($1) AND a.attname = $2 AND a.attnum > 0 AND NOT a.attisdropped';

export const postgresVersionColumnReader = (connection: PostgresConnection): VersionColumnReader =>
    async (table: string): Promise<string | null> => {
        const [row] = await connection.all(COLUMN_TYPE_SQL, [quote(table), COLUMN]);

        if (typeof row === 'object' && row !== null && 'column_type' in row && typeof row.column_type === 'string') {
            return row.column_type;
        }

        return null;
    };

export const createPostgresVersionColumnGuard = (): VersionColumnGuard => new VersionColumnGuard(postgresVersionColumnRules);
