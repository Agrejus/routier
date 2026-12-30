import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { s } from '../schema';
import { logger } from '../utilities';
import { toExpression } from './parser';

/**
 * Single-character punctuation recognition.
 *
 * `SINGLE_CHARACTER_PUNCTUATION` lists characters the tokenizer emits as punctuation tokens.
 * Every entry is one mutant, and all twelve survived earlier rounds — plausibly equivalent,
 * since each of these characters appears only in syntax the parser rejects anyway, and
 * `toExpression` collapses every rejection to NOT_PARSABLE.
 *
 * They are not equivalent. The rejection message names the offending token
 * ("unexpected token '%'"), so a character dropped from the set cannot produce its own name
 * in the error. Asserting the token appears in the message distinguishes the original from
 * every mutant — and is worth having regardless, because a rejection that cannot say which
 * character it choked on is a poor diagnostic.
 */

// Compiled fresh per messageFor call: parse failures are cached per schema and
// logged only on first discovery, and several tests below share filter source.
const freshSchema = () => s.define('punctuation_target', {
    id: s.string().key(),
    name: s.string(),
    price: s.number(),
}).compile();

let warn: any;

beforeEach(() => {
    warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
    warn.mockRestore();
});

/** The failure message for raw filter source, supplied via toString so invalid JS is allowed. */
function messageFor(source: string): string {
    warn.mockClear();
    toExpression(freshSchema() as any, { toString: () => source } as any);

    expect(warn).toHaveBeenCalled();
    const [, context] = warn.mock.calls[warn.mock.calls.length - 1] as [string, any];

    return String(context?.error?.message ?? '');
}

describe('rejections name the offending character', () => {
    const cases: [name: string, character: string, source: string][] = [
        ['assignment', '=', '(r) => (r.price === 10) = 10'],
        ['semicolon', ';', '(r) => r.price === 10;'],
        ['comma', ',', '(r) => r.price === 10, r.name === "x"'],
        ['open brace', '{', '(r) => r.price === 10 {'],
        ['close brace', '}', '(r) => r.price === 10 }'],
        ['colon', ':', '(r) => r.price === 10 : 2'],
    ];

    it.each(cases)('names %s in the rejection message', (_name, character, source) => {
        // The character has to be recognised as punctuation to be reported as a token.
        // Dropping it from the set changes what the parser can say about it.
        expect(messageFor(source)).toContain(character);
    });

    it.each(cases)('rejects rather than silently accepting %s', (_name, _character, source) => {
        expect(messageFor(source).length).toBeGreaterThan(0);
    });
});

/**
 * The arithmetic characters are recognised by PARSING, not by a rejection naming them.
 *
 * They were in the rejection list above until the grammar learned precedence. A character dropped
 * from `SINGLE_CHARACTER_PUNCTUATION` now produces a parse failure instead of a working tree, which
 * distinguishes the original from the mutant at least as sharply as a message did.
 */
describe('arithmetic characters are recognised as operators', () => {
    const schema = s.define('arithmetic_target', {
        id: s.string().key(),
        name: s.string(),
        price: s.number(),
    }).compile();

    const parses = (source: string): boolean =>
        (toExpression(schema as any, { toString: () => source } as any) as { type?: string }).type !== 'not-parsable';

    it.each([
        ['modulo', '(r) => r.price % 2 === 0'],
        ['question mark', '(r) => (r.price > 5 ? r.price : 0) === 10'],
        ['ampersand', '(r) => (r.price & 1) === 0'],
        ['pipe', '(r) => (r.price | 1) === 11'],
        ['exponent', '(r) => r.price ** 2 === 100'],
        ['nullish coalescing', "(r) => (r.name ?? '') === 'x'"],
        ['shift', '(r) => (r.price << 1) === 20'],
        ['asterisk', '(r) => r.price * 2 === 20'],
        ['plus', '(r) => r.price + 1 === 11'],
        ['minus', '(r) => r.price - 1 === 9'],
        ['slash', '(r) => r.price / 2 === 5'],
    ])('parses %s', (_name, source) => {
        expect(parses(source)).toBe(true);
    });
});

/**
 * Bracket-access dispatch.
 *
 * `parser.ts:621` decides whether `r[...]` is a param-driven property (`r[p.field]`) or an
 * unsupported access, behind a four-part guard. Weakening any conjunct routes input down the
 * wrong branch — but both branches end in a rejection, and `toExpression` reports both as
 * NOT_PARSABLE, so only the message reveals which branch ran.
 */
describe('bracket access dispatch', () => {
    it('reports unsupported access for a bare identifier when params are supplied', () => {
        // The identifier is not the params name, so this is not a param path. Routing it to
        // the param branch instead would report a missing property rather than unsupported
        // access.
        expect(messageFor('([r, p]) => r[someVar] === "x"')).toMatch(/bracket access/i);
    });

    it('reports unsupported access for a bare identifier when no params exist', () => {
        // With no params name there is no param branch to take at all.
        expect(messageFor('(r) => r[someVar] === "x"')).toMatch(/bracket access/i);
    });

    it('reports unsupported access for a numeric index', () => {
        // A number token is neither a string key nor an identifier.
        expect(messageFor('(r) => r[0] === "x"')).toMatch(/bracket access/i);
    });

    it('names the offending token in the bracket-access message', () => {
        expect(messageFor('(r) => r[someVar] === "x"')).toContain('someVar');
    });
});
