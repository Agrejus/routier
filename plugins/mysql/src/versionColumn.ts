import { ConcurrencyDbPlugin } from '@routier/core/plugins';
import { VersionColumnGuard, VersionColumnReader } from '@routier/sql-plugin-core';
import type { PoolConnection } from 'mysql2/promise';

const COLUMN = ConcurrencyDbPlugin.VERSION_COLUMN;

const quote = (identifier: string): string => `\`${identifier.replaceAll('`', '``')}\``;

const TEXT_TYPES: ReadonlySet<string> = new Set(['char', 'varchar', 'tinytext', 'text', 'mediumtext', 'longtext']);

export const mysqlVersionColumnRules = {
    isText: (columnType: string): boolean => TEXT_TYPES.has(columnType.toLowerCase()),
    migration: (table: string): string =>
        `ALTER TABLE ${quote(table)} MODIFY ${quote(COLUMN)} VARCHAR(255) NULL;`,
};

const COLUMN_TYPE_SQL =
    'SELECT DATA_TYPE AS column_type FROM information_schema.COLUMNS ' +
    'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?';

export const mysqlVersionColumnReader = (connection: PoolConnection): VersionColumnReader =>
    async (table: string): Promise<string | null> => {
        const [rows] = await connection.execute(COLUMN_TYPE_SQL, [table, COLUMN]);
        const row = Array.isArray(rows) ? rows[0] : undefined;

        if (typeof row === 'object' && row !== null && 'column_type' in row && typeof row.column_type === 'string') {
            return row.column_type;
        }

        return null;
    };

export const createMysqlVersionColumnGuard = (): VersionColumnGuard => new VersionColumnGuard(mysqlVersionColumnRules);
