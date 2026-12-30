import { describe, it, expect } from '@jest/globals';
import { s } from '../builder';
import { SchemaComputed } from '../table/SchemaComputed';
import { SchemaFunction } from '../table/SchemaFunction';
import { compiledSchemaToJsonSchema, createStandardJsonSchemaProps, extractTypeInfo } from './standardJsonSchema';

const noInjection: null = null;
const key = { type: 'string', 'x-routier': { isKey: true, propertyName: 'id' } };
const collectionMeta = { collectionName: 'orders', idProperties: ['id'], hasIdentities: false, hasIdentityKeys: false };

const orders = s.define('orders', {
    id: s.string().key(),
    customer: s.object({
        code: s.number(),
        name: s.string().optional(),
        note: s.string().nullable(),
        total: new SchemaComputed(() => 1, null),
        label: new SchemaFunction(() => 2, null)
    })
}).compile();

const plainChildren = {
    code: { type: 'number', 'x-routier': { propertyName: 'code' } },
    name: { type: 'string', 'x-routier': { propertyName: 'name' } },
    note: { type: ['string', 'null'], 'x-routier': { propertyName: 'note' } }
};

const derived = (name: string, isComputed: boolean, source: string) => ({
    type: 'object',
    description: isComputed ? 'Computed property (derived value)' : 'Function property (derived value)',
    'x-routier': { isComputed, isFunction: !isComputed, functionSource: source, injected: noInjection, propertyName: name }
});

const hidden = s.string();
hidden.isUnmapped = true;

describe('compiledSchemaToJsonSchema objects', () => {
    it('keeps nested properties inside their parent for input', () => {
        expect(compiledSchemaToJsonSchema(orders, 'draft-2020-12', false)).toEqual({
            $schema: 'https://json-schema.org/draft/2020-12/schema',
            type: 'object',
            properties: {
                id: key,
                customer: { type: 'object', properties: plainChildren, required: ['code'], 'x-routier': { propertyName: 'customer' } }
            },
            required: ['id', 'customer'],
            'x-routier': collectionMeta
        });
    });

    it('lists derived children of an output object without requiring them', () => {
        const customer = compiledSchemaToJsonSchema(orders, 'draft-2020-12', true).properties;

        expect(customer).toEqual(expect.objectContaining({
            customer: {
                type: 'object',
                properties: { ...plainChildren, total: derived('total', true, '() => 1'), label: derived('label', false, '() => 2') },
                required: ['code'],
                'x-routier': { propertyName: 'customer' }
            }
        }));
    });

    it.each([
        ['an empty object', s.object({}), { type: 'object', properties: {} }],
        ['an object of only optional children', s.object({ a: s.string().optional() }), { type: 'object', properties: { a: { type: 'string', 'x-routier': { propertyName: 'a' } } } }],
        ['an input object of only derived children', s.object({ total: new SchemaComputed(() => 1, null) }), { type: 'object' }],
    ])('converts %s', (_label, value, expected) => {
        const schema = s.define('orders', { id: s.string().key(), value }).compile();

        expect(compiledSchemaToJsonSchema(schema, 'draft-2020-12', false).properties).toEqual({
            id: key,
            value: { ...expected, 'x-routier': { propertyName: 'value' } }
        });
    });
});

describe('compiledSchemaToJsonSchema property selection', () => {
    const tracked = s.define('orders', { id: s.string().key() }).modify(x => ({ total: x.computed(() => 1).tracked() })).compile();
    const unmapped = s.define('orders', { id: s.string().key(), hidden }).compile();
    const derivedOnly = s.define('orders', { id: s.string().key() }).modify(x => ({ total: x.computed(() => 1) })).compile();

    it('leaves a tracked computed property out of the input schema', () => {
        expect(compiledSchemaToJsonSchema(tracked, 'draft-2020-12', false).properties).toEqual({ id: key });
    });

    it.each([false, true])('leaves an unmapped stored property out when output is %s', (useOutputType) => {
        expect(compiledSchemaToJsonSchema(unmapped, 'draft-2020-12', useOutputType).properties).toEqual({ id: key });
    });

    it('builds the input schema by default', () => {
        expect(compiledSchemaToJsonSchema(derivedOnly, 'draft-2020-12').properties).toEqual({ id: key });
    });

    it.each([
        ['draft-2020-12', 'https://json-schema.org/draft/2020-12/schema'],
        ['draft-07', 'http://json-schema.org/draft-07/schema#'],
        ['openapi-3.0', 'http://json-schema.org/draft-04/schema#'],
    ])('names the %s dialect', (target, expected) => {
        expect(compiledSchemaToJsonSchema(derivedOnly, target).$schema).toBe(expected);
    });

    it.each(['draft-07', 'openapi-3.0'])('marks a nullable property with a flag for %s', (target) => {
        const schema = s.define('orders', { id: s.string().key(), value: s.number().nullable() }).compile();

        expect(compiledSchemaToJsonSchema(schema, target).properties).toEqual(expect.objectContaining({
            value: { type: 'number', nullable: true, 'x-routier': { propertyName: 'value' } }
        }));
    });
});

describe('standard props', () => {
    it('advertises input and output type slots', () => {
        expect(createStandardJsonSchemaProps(orders).types).toStrictEqual({ input: undefined, output: undefined });
    });

    it('names the inferred types after the collection', () => {
        expect(extractTypeInfo(orders)).toEqual({ inputType: 'InferCreateType<orders>', outputType: 'InferType<orders>' });
    });
});
