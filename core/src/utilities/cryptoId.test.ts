import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { CRYPTO_ID_LENGTH, cryptoId } from './cryptoId';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

const fillWith = (bytes: readonly number[]) => <T extends ArrayBufferView | null>(array: T): T => {
    if (array instanceof Uint8Array) {
        array.set(bytes.slice(0, array.length));
    }
    return array;
};

describe('cryptoId', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');

    afterEach(() => {
        jest.restoreAllMocks();
        if (descriptor != null) {
            Object.defineProperty(globalThis, 'crypto', descriptor);
        }
    });

    it('returns 21 characters by default', () => {
        expect(CRYPTO_ID_LENGTH).toBe(21);
        expect(cryptoId()).toHaveLength(21);
    });

    it('uses only URL-safe characters', () => {
        expect(cryptoId(500)).toMatch(/^[A-Za-z0-9_-]{500}$/);
    });

    it.each([1, 2, 64])('returns the requested length %i', length => {
        expect(cryptoId(length)).toHaveLength(length);
    });

    it('maps each random byte to the alphabet by its low six bits', () => {
        const bytes = [0, 1, 25, 26, 51, 52, 61, 62, 63, 64, 255, 128];
        jest.spyOn(crypto, 'getRandomValues').mockImplementation(fillWith(bytes));

        expect(cryptoId(bytes.length)).toBe(bytes.map(byte => ALPHABET.charAt(byte & 63)).join(''));
    });

    it('draws its randomness from crypto.getRandomValues', () => {
        const spy = jest.spyOn(crypto, 'getRandomValues');

        cryptoId();

        expect(spy).toHaveBeenCalledTimes(1);
    });

    it('does not repeat across many calls', () => {
        const ids = new Set(Array.from({ length: 10_000 }, () => cryptoId()));

        expect(ids.size).toBe(10_000);
    });

    it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('refuses the length %p', length => {
        expect(() => cryptoId(length)).toThrow(RangeError);
    });

    it('refuses to fall back to a weak source when crypto is missing', () => {
        Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });

        expect(() => cryptoId()).toThrow('cryptoId needs crypto.getRandomValues');
    });

    it('refuses when crypto has no getRandomValues', () => {
        Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true });

        expect(() => cryptoId()).toThrow('cryptoId needs crypto.getRandomValues');
    });
});
