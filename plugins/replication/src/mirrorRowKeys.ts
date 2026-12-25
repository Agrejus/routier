import type { BulkPersistChanges, BulkPersistResult, ReadonlySchemaCollection } from '@routier/core/collections';
import type { CompiledSchema, SchemaId } from '@routier/core/schema';
import type { UnknownRecord } from '@routier/core/utilities';

type Schema = CompiledSchema<UnknownRecord>;

const rowKey = (schema: Schema, schemaId: SchemaId, row: UnknownRecord): string | null => {
    const ids = schema.idProperties.map(property => row[property.getResolvedName()]);
    return ids.some(id => id == null) ? null : JSON.stringify([schemaId, ...ids]);
};

const changedRows = (changes: BulkPersistChanges, result: BulkPersistResult, schemaId: SchemaId): UnknownRecord[] => {
    const requested = changes.get(schemaId);
    const persisted = result.get(schemaId);
    return [
        ...(requested?.adds ?? []),
        ...(requested?.updates.map(update => update.entity) ?? []),
        ...(requested?.removes ?? []),
        ...(persisted?.adds ?? []),
        ...(persisted?.updates ?? []),
        ...(persisted?.removes ?? []),
    ];
};

export function mirrorRowKeys(changes: BulkPersistChanges, result: BulkPersistResult, schemas: ReadonlySchemaCollection): string[] {
    const keys = new Set<string>();
    const schemaIds = new Set([...changes.keys(), ...result.keys()]);

    for (const schemaId of schemaIds) {
        const schema = schemas.get<UnknownRecord>(schemaId);

        if (schema == null) {
            continue;
        }

        for (const row of changedRows(changes, result, schemaId)) {
            const key = rowKey(schema, schemaId, row);

            if (key != null) {
                keys.add(key);
            }
        }
    }

    return [...keys];
}
