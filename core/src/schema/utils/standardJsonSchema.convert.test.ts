import { describe, it, expect } from '@jest/globals';
import { s } from '../builder';
import { PropertyInfo } from '../PropertyInfo';
import { SchemaArray } from '../property/types/SchemaArray';
import { SchemaComputed } from '../table/SchemaComputed';
import { SchemaFunction } from '../table/SchemaFunction';
import { propertyInfoToJsonSchema } from './standardJsonSchema';

const noInjection: null = null;
const info = <T,>(schema: ConstructorParameters<typeof PropertyInfo<T>>[0]) => new PropertyInfo(schema, 'value');
const meta = (extra: Record<string, string | number | boolean | null | string[]> = {}) => ({ 'x-routier': { ...extra, propertyName: 'value' } });

const nameless = s.vector(3);
nameless.dimensions = null;

const bodiless = new SchemaComputed(undefined, null);
const opaqueBody = new SchemaComputed({ toString: () => { throw new Error('opaque'); } }, null);

const computedOutput = {
    type: 'object',
    description: 'Computed property (derived value)',
    'x-routier': { isComputed: true, isFunction: false, functionSource: '(e) => e', injected: 5, propertyName: 'total' }
};
const functionOutput = {
    type: 'object',
    description: 'Function property (derived value)',
    'x-routier': { isComputed: false, isFunction: true, functionSource: '() => 1', injected: noInjection, propertyName: 'label' }
};

describe('propertyInfoToJsonSchema types', () => {
    it.each([
        ['boolean', info(s.boolean()), { type: 'boolean' }],
        ['date', info(s.date()), { type: 'string', format: 'date-time' }],
        ['file', info(s.file()), { type: 'object' }],
        ['vector', info(s.vector(3)), { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }],
        ['vector without dimensions', info(nameless), { type: 'array', items: { type: 'number' } }],
        ['array without an item schema', info(new SchemaArray<string, never>()), { type: 'array', items: { type: 'object' } }],
        ['array of booleans', info(s.array(s.boolean())), { type: 'array', items: { type: 'boolean' } }],
        ['array of dates', info(s.array(s.date())), { type: 'array', items: { type: 'string', format: 'date-time' } }],
        ['array of arrays', info(s.array(s.array(s.number()))), { type: 'array', items: { type: 'array', items: { type: 'number' } } }],
        ['array of item-less arrays', info(s.array(new SchemaArray<string, never>())), { type: 'array', items: { type: 'array', items: { type: 'object' } } }],
        ['array of vectors', info(s.array(s.vector(2))), { type: 'array', items: { type: 'object' } }],
        ['array of empty objects', info(s.array(s.object({}))), { type: 'array', items: { type: 'object', properties: {}, description: 'Array item object schema' } }],
    ])('converts %s', (_label, property, expected) => {
        expect(propertyInfoToJsonSchema(property, 'draft-2020-12')).toEqual({ ...expected, ...meta() });
    });
});

describe('propertyInfoToJsonSchema array of objects', () => {
    const items = <T extends object>(schema: T) => ({ type: 'array', items: schema, ...meta() });

    it('lists every child and requires only the plain ones', () => {
        const schema = s.array(s.object({ a: s.string(), b: s.number().optional(), c: s.string().nullable() }));

        expect(propertyInfoToJsonSchema(new PropertyInfo(schema, 'value'), 'draft-2020-12')).toEqual(items({
            type: 'object',
            properties: {
                a: { type: 'string', 'x-routier': { propertyName: 'a' } },
                b: { type: 'number', 'x-routier': { propertyName: 'b' } },
                c: { type: ['string', 'null'], 'x-routier': { propertyName: 'c' } }
            },
            required: ['a']
        }));
    });

    it('omits required when every child is optional', () => {
        const schema = s.array(s.object({ b: s.number().optional() }));

        expect(propertyInfoToJsonSchema(new PropertyInfo(schema, 'value'), 'draft-2020-12')).toEqual(items({
            type: 'object',
            properties: { b: { type: 'number', 'x-routier': { propertyName: 'b' } } }
        }));
    });

    it('ignores entries that are not schemas', () => {
        const schema = s.array(s.object({ junk: 5, nothing: null, plain: {}, a: s.string() }));

        expect(propertyInfoToJsonSchema(new PropertyInfo(schema, 'value'), 'draft-2020-12')).toEqual(items({
            type: 'object',
            properties: { a: { type: 'string', 'x-routier': { propertyName: 'a' } } },
            required: ['a']
        }));
    });

    it('falls back when an input item has only derived children', () => {
        const schema = s.array(s.object({ total: new SchemaComputed((e: number) => e, 5), label: new SchemaFunction(() => 1, undefined) }));

        expect(propertyInfoToJsonSchema(new PropertyInfo(schema, 'value'), 'draft-2020-12')).toEqual(items({
            type: 'object',
            properties: {},
            description: 'Array item object schema'
        }));
    });

    it('keeps derived children of an output item without requiring them', () => {
        const schema = s.array(s.object({ total: new SchemaComputed((e: number) => e, 5), label: new SchemaFunction(() => 1, undefined) }));

        expect(propertyInfoToJsonSchema(new PropertyInfo(schema, 'value'), 'draft-2020-12', new Set(), true)).toEqual(items({
            type: 'object',
            properties: { total: computedOutput, label: functionOutput }
        }));
    });
});

describe('propertyInfoToJsonSchema derived properties', () => {
    const output = <T,>(property: PropertyInfo<T>) => propertyInfoToJsonSchema(property, 'draft-2020-12', new Set(), true);

    it('describes a computed property for output', () => {
        expect(output(new PropertyInfo(new SchemaComputed((e: number) => e, 5), 'total'))).toEqual(computedOutput);
    });

    it('describes a function property for output', () => {
        expect(output(new PropertyInfo(new SchemaFunction(() => 1, undefined), 'label'))).toEqual(functionOutput);
    });

    it('leaves out the source of a computed property without a body', () => {
        expect(output(new PropertyInfo(bodiless, 'value'))).toEqual({
            type: 'object',
            description: 'Computed property (derived value)',
            ...meta({ isComputed: true, isFunction: false, injected: null })
        });
    });

    it('stores a null source when the body cannot be printed', () => {
        expect(output(new PropertyInfo(opaqueBody, 'value'))).toEqual({
            type: 'object',
            description: 'Computed property (derived value)',
            ...meta({ isComputed: true, isFunction: false, functionSource: null, injected: null })
        });
    });

    it('stores a null injected value when it cannot be serialized', () => {
        const property = new PropertyInfo(new SchemaFunction(() => 1, BigInt(10)), 'label');

        expect(output(property)).toEqual({ ...functionOutput, 'x-routier': { ...functionOutput['x-routier'], injected: null } });
    });

    it('reduces a derived property to metadata for input', () => {
        expect(propertyInfoToJsonSchema(new PropertyInfo(new SchemaComputed((e: number) => e, 5), 'value'), 'draft-07')).toEqual(meta());
    });
});

describe('propertyInfoToJsonSchema metadata', () => {
    it.each([
        ['key', info(s.string().key()), 'string', { isKey: true }],
        ['identity', info(s.number().identity()), 'number', { isIdentity: true }],
        ['readonly', info(s.string().readonly()), 'string', { isReadonly: true }],
        ['distinct', info(s.string().distinct()), 'string', { isDistinct: true }],
        ['sensitive', info(s.string().sensitive()), 'string', { isSensitive: true }],
        ['searchable', info(s.string().searchable()), 'string', { isSearchable: true }],
        ['indexes', info(s.string().index('by_value')), 'string', { indexes: ['by_value'] }],
        ['serializer alone', info(s.string().serialize(v => v.trim())), 'string', { hasCustomSerialization: true }],
        ['deserializer alone', info(s.string().deserialize(v => String(v))), 'string', { hasCustomSerialization: true }],
        ['static default', info(s.string().default('x')), 'string', { hasDefault: true, defaultValue: 'x' }],
        ['falsy default', info(s.number().default(0)), 'number', { hasDefault: true, defaultValue: 0 }],
        ['function default', info(s.string().default(() => 'x')), 'string', { hasDefault: true, defaultIsFunction: true }],
        ['storage name', info(s.string().from('raw_value')), 'string', { from: 'raw_value' }],
        ['nothing', info(s.string()), 'string', {}],
    ])('records %s', (_label, property, type, expected) => {
        expect(propertyInfoToJsonSchema(property, 'draft-2020-12')).toEqual({ type, ...meta(expected) });
    });
});
