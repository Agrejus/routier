import { beforeAll, describe, expect, it } from '@jest/globals';
import fc from 'fast-check';
import { decrypt, encrypt, isEnvelope } from '../cipher';
import { createKeyring, type Keyring } from '../keyring';

const secret = () => crypto.getRandomValues(new Uint8Array(32));

const DOCUMENTED_FAILURES = [
    /^Malformed encrypted value\. /,
    /^Could not decrypt a value written with key '/,
    /^No key '/,
];

const textArbitrary = fc.string({ unit: 'binary', maxLength: 120 });

const modeArbitrary = fc.record({ deterministic: fc.boolean() });

const base64UrlArbitrary = fc.string({
    unit: fc.constantFrom(...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'),
    maxLength: 40,
});

const envelopeLikeArbitrary = fc.oneof(
    fc.string(),
    fc.string().map(rest => `renc1.${rest}`),
    fc.tuple(fc.constantFrom('k', 'other', ''), base64UrlArbitrary, base64UrlArbitrary)
        .map(([keyId, iv, ciphertext]) => ['renc1', keyId, iv, ciphertext].join('.')),
);

const flipBit = (part: string, position: number, bit: number): string => {
    const bytes = Buffer.from(part, 'base64url');
    const index = position % bytes.length;
    bytes[index] = (bytes[index] ?? 0) ^ (1 << bit);

    return bytes.toString('base64url');
};

const rejection = async (pending: Promise<string>): Promise<string> =>
    pending.then(
        () => 'resolved',
        (error: Error) => error.message,
    );

const isDocumented = (message: string) => DOCUMENTED_FAILURES.some(pattern => pattern.test(message));

describe('cipher properties', () => {
    let keyring: Keyring;
    let impostor: Keyring;
    let rotated: Keyring;
    let retired: Keyring;

    beforeAll(async () => {
        const oldSecret = secret();
        keyring = await createKeyring({ activeKeyId: 'k', keys: { k: secret() } });
        impostor = await createKeyring({ activeKeyId: 'k', keys: { k: secret() } });
        retired = await createKeyring({ activeKeyId: 'old', keys: { old: oldSecret } });
        rotated = await createKeyring({ activeKeyId: 'new', keys: { old: oldSecret, new: secret() } });
    });

    it('decrypts every envelope back to the text that went in', async () => {
        await fc.assert(
            fc.asyncProperty(textArbitrary, modeArbitrary, async (text, mode) => {
                const envelope = await encrypt(keyring, text, mode);

                expect(isEnvelope(envelope)).toBe(true);
                expect(await decrypt(keyring, envelope)).toBe(text);
            }),
        );
    });

    it('writes the envelope as version, active key id, iv and ciphertext', async () => {
        await fc.assert(
            fc.asyncProperty(textArbitrary, modeArbitrary, async (text, mode) => {
                const [version, keyId, iv, ciphertext, ...rest] = (await encrypt(keyring, text, mode)).split('.');

                expect({ version, keyId, rest }).toEqual({ version: 'renc1', keyId: 'k', rest: [] });
                expect(Buffer.from(iv ?? '', 'base64url')).toHaveLength(12);
                expect(Buffer.from(ciphertext ?? '', 'base64url')).toHaveLength(new TextEncoder().encode(text).length + 16);
            }),
        );
    });

    it('encrypts equal text differently every time in randomised mode', async () => {
        await fc.assert(
            fc.asyncProperty(textArbitrary, async text => {
                const first = await encrypt(keyring, text, { deterministic: false });
                const second = await encrypt(keyring, text, { deterministic: false });

                expect(first).not.toBe(second);
            }),
        );
    });

    it('encrypts equal text identically in deterministic mode', async () => {
        await fc.assert(
            fc.asyncProperty(textArbitrary, async text => {
                const first = await encrypt(keyring, text, { deterministic: true });
                const second = await encrypt(keyring, text, { deterministic: true });

                expect(first).toBe(second);
            }),
        );
    });

    it('encrypts different text differently in deterministic mode', async () => {
        await fc.assert(
            fc.asyncProperty(textArbitrary, textArbitrary, async (left, right) => {
                fc.pre(left !== right);

                const first = await encrypt(keyring, left, { deterministic: true });
                const second = await encrypt(keyring, right, { deterministic: true });

                expect(first).not.toBe(second);
            }),
        );
    });

    it('rejects an envelope with any single bit flipped in its iv or ciphertext', async () => {
        await fc.assert(
            fc.asyncProperty(
                textArbitrary,
                modeArbitrary,
                fc.constantFrom(2, 3),
                fc.nat(),
                fc.integer({ min: 0, max: 7 }),
                async (text, mode, part, position, bit) => {
                    const parts = (await encrypt(keyring, text, mode)).split('.');
                    parts[part] = flipBit(parts[part] ?? '', position, bit);

                    expect(await rejection(decrypt(keyring, parts.join('.')))).toMatch(/^Could not decrypt a value written with key 'k'/);
                },
            ),
        );
    });

    it('rejects an envelope read with different key material under the same id', async () => {
        await fc.assert(
            fc.asyncProperty(textArbitrary, modeArbitrary, async (text, mode) => {
                const envelope = await encrypt(keyring, text, mode);

                expect(await rejection(decrypt(impostor, envelope))).toMatch(/^Could not decrypt a value written with key 'k'/);
            }),
        );
    });

    it('reads a value written before a key rotation', async () => {
        await fc.assert(
            fc.asyncProperty(textArbitrary, modeArbitrary, async (text, mode) => {
                const envelope = await encrypt(retired, text, mode);

                expect(await decrypt(rotated, envelope)).toBe(text);
            }),
        );
    });

    it('fails on any other input with one of the documented errors', async () => {
        await fc.assert(
            fc.asyncProperty(envelopeLikeArbitrary, async input => {
                const message = await rejection(decrypt(keyring, input));

                expect({ input, documented: isDocumented(message) }).toEqual({ input, documented: true });
            }),
        );
    });
});
