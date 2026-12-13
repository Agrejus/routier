import { describe, it, expect } from '@jest/globals';
import { s } from '../builder';
import { compiledSchemaToJsonSchema, rehydrateSchemaFromJsonSchema, rehydrateSchemaFromJsonString } from './standardJsonSchema';

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
type JsonObject = { [key: string]: JsonValue };

const idProperty = { type: 'string', 'x-routier': { isKey: true } };

const rehydrate = (value: JsonObject, required: string[] = []) =>
    rehydrateSchemaFromJsonSchema({ properties: { id: idProperty, value }, required: ['id', ...required] }).compile();

const rehydrateValue = (value: JsonObject, required: string[] = []) =>
    rehydrate(value, required).properties.find(p => p.name === 'value');

const derived = (extra: JsonObject) => ({ type: 'object', 'x-routier': { isComputed: true, propertyName: 'value', ...extra } });

describe('rehydrateSchemaFromJsonString errors', () => {
    it('passes a structural error through unchanged', () => {
        expect(() => rehydrateSchemaFromJsonString('{"type": "object"}')).toThrow(new Error('JSON Schema must have a properties object'));
    });

    it('rejects properties that are not an object', () => {
        expect(() => rehydrateSchemaFromJsonSchema({ properties: 'id' })).toThrow('JSON Schema must have a properties object');
    });
});

describe('rehydrateSchemaFromJsonSchema types', () => {
    it.each([
        ['a nullable type listed after null', { type: ['null', 'number'] }, 'Number'],
        ['an integer', { type: 'integer' }, 'Number'],
        ['a number with a date-time format', { type: 'number', format: 'date-time' }, 'Number'],
        ['an unknown type', { type: 'mystery' }, 'Object'],
        ['an object without properties', { type: 'object' }, 'Object'],
        ['an array of strings', { type: 'array', items: { type: 'string' } }, 'Array'],
    ])('rebuilds %s', (_label, value, expected) => {
        expect(rehydrateValue(value)?.type).toBe(expected);
    });

    it('keeps nullability declared after null in a type list', () => {
        expect(rehydrateValue({ type: ['null', 'number'] })?.isNullable).toBe(true);
    });

    it('reads a draft-07 nullable flag', () => {
        expect(rehydrateValue({ type: 'string', nullable: true })?.isNullable).toBe(true);
    });

    it('does not read nullability from a type named null', () => {
        expect(rehydrateValue({ type: 'null' })?.isNullable).toBe(false);
    });

    it.each([
        ['numbers', { type: 'number', enum: [1, 2] }, [1, 2]],
        ['a non-list number enum', { type: 'number', enum: 5 }, []],
        ['a non-list string enum', { type: 'string', enum: 'ab' }, []],
    ])('reads literals from %s', (_label, value, expected) => {
        expect(rehydrateValue(value, ['value'])?.literals).toEqual(expected);
    });

    it.each([
        ['missing', { type: 'object' }],
        ['not an object', { type: 'object', properties: 'ab' }],
    ])('rebuilds an empty object when properties are %s', (_label, value) => {
        expect(rehydrateValue(value)?.children).toEqual([]);
    });

    it.each([
        ['typed items', { type: 'array', items: { type: 'string' } }, 'String'],
        ['no items', { type: 'array' }, 'Object'],
    ])('rebuilds an array with %s', (_label, value, expected) => {
        expect(rehydrateValue(value)?.innerSchema?.type).toBe(expected);
    });
});

describe('rehydrateSchemaFromJsonSchema modifiers', () => {
    it.each([
        ['a key on an array', { type: 'array', 'x-routier': { isKey: true } }],
        ['a storage name on an etag', { type: 'number', 'x-routier': { etagSource: '(a, b) => a - b', from: 'raw' } }],
        ['an identity on a boolean', { type: 'boolean', 'x-routier': { isIdentity: true } }],
        ['readonly on an array', { type: 'array', 'x-routier': { isReadonly: true } }],
        ['distinct on an array', { type: 'array', 'x-routier': { isDistinct: true } }],
        ['sensitive after an identity', { type: 'object', 'x-routier': { isSensitive: true, isIdentity: true } }],
        ['searchable on a number', { type: 'number', 'x-routier': { isSearchable: true } }],
        ['optional and nullable after an identity', { type: 'number', nullable: true, 'x-routier': { isIdentity: true } }],
        ['indexes after nullable', { type: 'number', nullable: true, 'x-routier': { indexes: ['by_value'] } }],
        ['a default after an identity', { type: 'number', 'x-routier': { isIdentity: true, hasDefault: true, defaultValue: 1 } }],
    ])('skips %s it cannot take', (_label, value) => {
        expect(() => rehydrate(value)).not.toThrow();
    });
});

describe('rehydrateSchemaFromJsonSchema derived properties', () => {
    it('rebuilds a function property as a function', () => {
        const original = s.define('users', { id: s.string().key() }).modify(x => ({ value: x.function(() => 1) })).compile();
        const rebuilt = rehydrateSchemaFromJsonSchema(compiledSchemaToJsonSchema(original, 'draft-2020-12', true)).compile();

        expect(rebuilt.properties.find(p => p.name === 'value')?.type).toBe('Function');
    });

    it('injects null when no injected value was stored', () => {
        expect(rehydrateValue(derived({ functionSource: '() => 1' }))?.injected).toBeNull();
    });

    it.each([
        ['computed', true, 'Computed property value could not be rehydrated: function source not available'],
        ['function', false, 'Function property value could not be rehydrated: function source not available'],
    ])('rebuilds a %s property without source as a placeholder', (_label, isComputed, message) => {
        const compiled = rehydrate({ type: 'object', 'x-routier': { isComputed, isFunction: !isComputed, propertyName: 'value' } });
        const property = compiled.properties.find(p => p.name === 'value');

        expect(() => property?.functionBody?.({}, compiled.collectionName)).toThrow(new Error(message));
    });

    it('rebuilds unparseable source as a function that explains the failure', () => {
        const compiled = rehydrate(derived({ functionSource: 'not a function' }));
        const property = compiled.properties.find(p => p.name === 'value');

        expect(() => property?.functionBody?.({}, compiled.collectionName))
            .toThrow(new Error('Cannot recreate computed property value: Function source is not an arrow function'));
    });

    it('keeps unparseable source re-serializable', () => {
        const property = rehydrateValue(derived({ functionSource: 'not a function' }));

        expect(String(property?.functionBody)).toBe('() => { throw new Error("Cannot recreate computed property value"); }');
    });
});
