import fc from "fast-check";

export type SearchDocument = {
    id: string;
    title: string;
    body: string;
};

type StopWords = "english" | "none" | readonly string[];

export type SearchTokenizeOptions = {
    lowercase?: boolean;
    minTokenLength?: number;
    maxTokenLength?: number;
    stopWords?: StopWords;
};

const LONG_STEM = "x".repeat(63);

const SEARCH_WORDS = [
    "copper", "Copper", "COPPER", "pipe", "Pipe", "steel", "rod",
    "the", "and", "a", "I", "is", "to",
    "x1", "42", "7",
    "café", "Café", "naïve", "über", "ÜBER",
    `${LONG_STEM}a`, `${LONG_STEM}ab`, `${LONG_STEM}abc`,
] as const;

const SEPARATORS = [" ", "  ", ", ", "-", "_", ".", "!?", "\n", "/", "'"] as const;

const searchWordsArbitrary = (options: { minLength: number; maxLength: number }) =>
    fc.array(fc.constantFrom<string>(...SEARCH_WORDS), options);

const joinWords = (words: readonly string[], separators: readonly string[]): string =>
    words.map((word, index) => `${word}${separators[index % separators.length]}`).join("");

const separatorsArbitrary = fc.array(fc.constantFrom<string>(...SEPARATORS), { minLength: 1, maxLength: 4 });

export const searchTextArbitrary = fc.tuple(searchWordsArbitrary({ minLength: 0, maxLength: 8 }), separatorsArbitrary)
    .map(([words, separators]) => joinWords(words, separators));

export const searchDocumentsArbitrary: fc.Arbitrary<SearchDocument[]> = fc.uniqueArray(
    fc.record({ id: fc.stringMatching(/^[a-z0-9]{1,3}$/), title: searchTextArbitrary, body: searchTextArbitrary }),
    { selector: document => document.id, maxLength: 8 },
);

export const searchQueryWordsArbitrary = searchWordsArbitrary({ minLength: 1, maxLength: 4 });

export const searchOptionsArbitrary: fc.Arbitrary<SearchTokenizeOptions> = fc.record({
    lowercase: fc.boolean(),
    minTokenLength: fc.integer({ min: 1, max: 3 }),
    maxTokenLength: fc.constantFrom(3, 64, 70),
    stopWords: fc.constantFrom<StopWords>("none", "english", ["copper", "PIPE"]),
}, { requiredKeys: [] });

const caseVariants = (character: string): string[] =>
    [character.toLowerCase(), character.toUpperCase()].filter(variant => variant.toLowerCase() === character.toLowerCase());

export const recasedArbitrary = (text: string): fc.Arbitrary<string> =>
    fc.tuple(...[...text].map(character => fc.constantFrom(character, ...caseVariants(character))))
        .map(characters => characters.join(""));
