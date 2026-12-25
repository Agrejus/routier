import { describe, expect, it } from '@jest/globals';
import { s } from '@routier/core/schema';
import { VersionColumnGuard, VersionColumnReader, VersionColumnTypeError } from './versionColumn';

const unversioned = s.define('guard_unversioned', { id: s.string().key() }).compile();
const plain = s.define('guard_plain', { id: s.string().key(), __version: s.string() }).compile();
const other = s.define('guard_other', { id: s.string().key(), __version: s.string() }).compile();

const rules = {
    isText: (columnType: string) => columnType === 'text',
    migration: (table: string) => `MIGRATE ${table}`,
};

const reader = (types: Record<string, string | null>) => {
    const asked: string[] = [];
    const read: VersionColumnReader = async table => {
        asked.push(table);
        return types[table] ?? null;
    };
    return { asked, read };
};

describe('VersionColumnGuard', () => {

    it('accepts a text column', async () => {
        const { read } = reader({ guard_plain: 'text' });

        await expect(new VersionColumnGuard(rules).verify([plain], read)).resolves.toBeUndefined();
    });

    it('accepts a table that does not exist yet', async () => {
        const { read } = reader({});

        await expect(new VersionColumnGuard(rules).verify([plain], read)).resolves.toBeUndefined();
    });

    it('refuses a numeric column and names the table, the type and the migration', async () => {
        const { read } = reader({ guard_plain: 'double precision' });

        const error = await new VersionColumnGuard(rules).verify([plain], read).then((): null => null, (failure: Error) => failure);

        expect(error).toBeInstanceOf(VersionColumnTypeError);
        expect(error).toMatchObject({ name: 'VersionColumnTypeError', table: 'guard_plain', columnType: 'double precision', migration: 'MIGRATE guard_plain' });
        expect(error?.message).toContain("Table 'guard_plain' stores the hidden __version column as double precision");
        expect(error?.message).toContain('Nothing was saved. Run this once, then save again: MIGRATE guard_plain');
    });

    it('does not look at a schema without the hidden column', async () => {
        const { asked, read } = reader({ guard_unversioned: 'double precision' });

        await new VersionColumnGuard(rules).verify([unversioned], read);

        expect(asked).toEqual([]);
    });

    it('does nothing for an empty list', async () => {
        const { asked, read } = reader({});

        await new VersionColumnGuard(rules).verify([], read);

        expect(asked).toEqual([]);
    });

    it('asks once per table and remembers a column that passed', async () => {
        const { asked, read } = reader({ guard_plain: 'text' });
        const guard = new VersionColumnGuard(rules);

        await guard.verify([plain], read);
        await guard.verify([plain], read);

        expect(asked).toEqual(['guard_plain']);
    });

    it('asks again after a refusal, so a column fixed while the app runs is accepted', async () => {
        const types: Record<string, string | null> = { guard_plain: 'integer' };
        const { asked, read } = reader(types);
        const guard = new VersionColumnGuard(rules);

        await expect(guard.verify([plain], read)).rejects.toThrow(VersionColumnTypeError);
        types.guard_plain = 'text';
        await guard.verify([plain], read);

        expect(asked).toEqual(['guard_plain', 'guard_plain']);
    });

    it('checks every table in the save and stops at the first refusal', async () => {
        const { asked, read } = reader({ guard_plain: 'integer', guard_other: 'text' });

        await expect(new VersionColumnGuard(rules).verify([plain, other], read)).rejects.toThrow(VersionColumnTypeError);

        expect(asked).toEqual(['guard_plain']);
    });

    it('keeps one cache per guard', async () => {
        const { asked, read } = reader({ guard_plain: 'text' });

        await new VersionColumnGuard(rules).verify([plain], read);
        await new VersionColumnGuard(rules).verify([plain], read);

        expect(asked).toEqual(['guard_plain', 'guard_plain']);
    });
});
