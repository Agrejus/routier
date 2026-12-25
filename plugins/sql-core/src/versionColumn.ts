import { ConcurrencyDbPlugin } from '@routier/core/plugins';
import { CompiledSchema } from '@routier/core/schema';

export class VersionColumnTypeError extends Error {

    readonly table: string;
    readonly columnType: string;
    readonly migration: string;

    constructor(table: string, columnType: string, migration: string) {
        super(
            `Table '${table}' stores the hidden ${ConcurrencyDbPlugin.VERSION_COLUMN} column as ${columnType}, but ConcurrencyDbPlugin now writes text tokens. ` +
            `Nothing was saved. Run this once, then save again: ${migration}`
        );
        this.name = 'VersionColumnTypeError';
        this.table = table;
        this.columnType = columnType;
        this.migration = migration;
    }
}

export type VersionColumnRules = {
    readonly isText: (columnType: string) => boolean;
    readonly migration: (table: string) => string;
};

export type VersionColumnReader = (table: string) => Promise<string | null>;

const carriesVersionColumn = (schema: CompiledSchema<{}>): boolean =>
    schema.properties.some(property => property.getResolvedName() === ConcurrencyDbPlugin.VERSION_COLUMN);

export class VersionColumnGuard {

    private readonly verified = new Set<string>();

    constructor(private readonly rules: VersionColumnRules) { }

    async verify(schemas: readonly CompiledSchema<{}>[], readColumnType: VersionColumnReader): Promise<void> {
        for (const schema of schemas) {
            await this.verifyOne(schema, readColumnType);
        }
    }

    private async verifyOne(schema: CompiledSchema<{}>, readColumnType: VersionColumnReader): Promise<void> {
        const table = schema.collectionName;

        if (this.verified.has(table) || !carriesVersionColumn(schema)) {
            return;
        }

        const columnType = await readColumnType(table);

        if (columnType != null && !this.rules.isText(columnType)) {
            throw new VersionColumnTypeError(table, columnType, this.rules.migration(table));
        }

        this.verified.add(table);
    }
}
