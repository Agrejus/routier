import { beforeAll, describe, expect, it } from '@jest/globals';
import fc from 'fast-check';
import { createKeyring, encryption, isEnvelope, type Keyring } from '../index';

type Cipher = ReturnType<typeof encryption>;

const secret = () => crypto.getRandomValues(new Uint8Array(32));

const textArbitrary = fc.string({ unit: 'binary', maxLength: 80 });

const stringArbitrary = fc.oneof(textArbitrary, textArbitrary.map(rest => `renc1.${rest}`));

const numberArbitrary = fc.double().filter(value => Object.is(value, -0) === false);

const hasNegativeZero = (value: fc.JsonValue): boolean =>
    Object.is(value, -0) || (value !== null && typeof value === 'object' && Object.values(value).some(hasNegativeZero));

const valueArbitrary = fc.oneof(
    stringArbitrary,
    numberArbitrary,
    fc.boolean(),
    fc.jsonValue({ maxDepth: 3 }).filter(value => value !== null && typeof value === 'object' && hasNegativeZero(value) === false),
);

const optionsArbitrary = fc.record({ searchable: fc.boolean() });

const readBack = async (cipher: Cipher, stored: Parameters<NonNullable<Cipher['from']>>[0]) => {
    if (cipher.from == null) {
        throw new Error('The encryption transform has no from().');
    }

    return cipher.from(stored);
};

describe('encryption transform properties', () => {
    let keyring: Keyring;

    beforeAll(async () => {
        keyring = await createKeyring({ activeKeyId: 'k1', keys: { k1: secret() } });
    });

    it('reads back every value it stores', async () => {
        await fc.assert(
            fc.asyncProperty(valueArbitrary, optionsArbitrary, async (value, options) => {
                const cipher = encryption(keyring, options);

                const stored = await cipher.to(value, {});

                expect(await readBack(cipher, stored)).toEqual(value);
            }),
        );
    });

    it('stores every non-null value as an envelope', async () => {
        await fc.assert(
            fc.asyncProperty(valueArbitrary, optionsArbitrary, async (value, options) => {
                const stored = await encryption(keyring, options).to(value, {});

                expect(isEnvelope(stored)).toBe(true);
            }),
        );
    });

    it('never stores a string in plain text', async () => {
        await fc.assert(
            fc.asyncProperty(stringArbitrary, optionsArbitrary, async (value, options) => {
                const stored = await encryption(keyring, options).to(value, {});

                expect(stored).not.toBe(value);
            }),
        );
    });

    it('leaves an already stored value alone', async () => {
        await fc.assert(
            fc.asyncProperty(valueArbitrary, optionsArbitrary, async (value, options) => {
                const cipher = encryption(keyring, options);
                const stored = await cipher.to(value, {});

                expect(await cipher.to(stored, {})).toBe(stored);
            }),
        );
    });

    it('stores equal values identically only when searchable', async () => {
        await fc.assert(
            fc.asyncProperty(valueArbitrary, optionsArbitrary, async (value, options) => {
                const cipher = encryption(keyring, options);

                const first = await cipher.to(value, {});
                const second = await cipher.to(value, {});

                expect(first === second).toBe(options.searchable);
            }),
        );
    });

    it('passes through a value that is not an envelope', async () => {
        await fc.assert(
            fc.asyncProperty(fc.jsonValue({ maxDepth: 2 }), optionsArbitrary, async (value, options) => {
                fc.pre(isEnvelope(value) === false);

                expect(await readBack(encryption(keyring, options), value)).toBe(value);
            }),
        );
    });

    it.each([null, undefined])('stores %p as itself', async value => {
        expect(await encryption(keyring).to(value, {})).toBe(value);
    });
});
