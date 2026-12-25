import { describe, expect, it } from '@jest/globals';
import { mysqlVersionColumnRules } from '../versionColumn';

describe('mysqlVersionColumnRules', () => {
    it.each(['varchar', 'char', 'text', 'tinytext', 'mediumtext', 'longtext', 'VARCHAR', 'Text'])('accepts %s', columnType => {
        expect(mysqlVersionColumnRules.isText(columnType)).toBe(true);
    });

    it.each(['double', 'int', 'bigint', 'decimal', 'float', 'json', 'blob', 'varbinary', ''])('refuses %p', columnType => {
        expect(mysqlVersionColumnRules.isText(columnType)).toBe(false);
    });

    it('names the MODIFY that converts the column to the VARCHAR(255) a new table gets', () => {
        expect(mysqlVersionColumnRules.migration('accounts'))
            .toBe('ALTER TABLE `accounts` MODIFY `__version` VARCHAR(255) NULL;');
    });

    it('quotes a table name that holds a backtick', () => {
        expect(mysqlVersionColumnRules.migration('we`ird'))
            .toBe('ALTER TABLE `we``ird` MODIFY `__version` VARCHAR(255) NULL;');
    });
});
