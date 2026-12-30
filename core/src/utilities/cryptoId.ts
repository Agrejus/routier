import { hasCryptoRandomValues } from './uuid';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

export const CRYPTO_ID_LENGTH = 21;

export const cryptoId = (length: number = CRYPTO_ID_LENGTH): string => {
    if (!Number.isInteger(length) || length < 1) {
        throw new RangeError(`cryptoId length must be a positive integer, got ${length}`);
    }

    if (!hasCryptoRandomValues()) {
        throw new Error('cryptoId needs crypto.getRandomValues, and this runtime does not provide it');
    }

    let id = '';

    for (const byte of crypto.getRandomValues(new Uint8Array(length))) {
        id += ALPHABET.charAt(byte & 63);
    }

    return id;
};
