import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { CHUNK_ROWS, decodeChunk, EncodedChunk, EncodedColumn, TransferEncoding, TransferPlan } from "@routier/core/transfer";
import { fuzzDecoder } from "./decoderTarget";
import { decoderSeeds } from "./seeds";

type TransferModule = typeof import("@routier/core/transfer");

jest.mock("@routier/core/transfer", () => {
    const real = jest.requireActual<TransferModule>("@routier/core/transfer");

    return { ...real, decodeChunk: jest.fn(real.decodeChunk) };
});

const actual = jest.requireActual<TransferModule>("@routier/core/transfer");
const mockedDecode = jest.mocked(decodeChunk);

const findingsOverSeeds = (): string[] => decoderSeeds().flatMap(seed => {
    try {
        fuzzDecoder(seed);
        return [];
    } catch (error) {
        return [error instanceof Error ? error.message : String(error)];
    }
});

const countOf = (chunk: EncodedChunk): number => {
    if (Number.isInteger(chunk.rowCount) === false || chunk.rowCount < 0 || chunk.rowCount > CHUNK_ROWS) {
        throw new Error("The transferred chunk is damaged: its row count.");
    }

    return chunk.rowCount;
};

const rowsOf = (plan: TransferPlan, chunk: EncodedChunk, value: null | undefined) =>
    Array.from({ length: countOf(chunk) }, () => Object.fromEntries(plan.columns.map(column => [column.name, value])));

const refusing = (error: Error) => () => {
    throw error;
};

type Decoded = { readonly plan: TransferPlan; readonly chunk: EncodedChunk; readonly seed: number };
type Forged = { readonly planned: TransferEncoding; readonly column: EncodedColumn };

const decodedOverSeeds = (): Decoded[] => decoderSeeds().flatMap((seed, index) => {
    const before = mockedDecode.mock.calls.length;
    try {
        fuzzDecoder(seed);
    } catch {
        return [];
    }
    return mockedDecode.mock.calls.slice(before).map(([plan, chunk]) => ({ plan, chunk, seed: index }));
});

const writtenAs = (encoding: TransferEncoding): TransferEncoding => encoding === "json-stringify" ? "json" : encoding;

const isEncoderFallback = (column: EncodedColumn): boolean => column.encoding === "clone" && column.data.some(value => value != null);

const forgedIn = ({ plan, chunk }: Decoded): Forged[] => plan.columns.flatMap(({ name, encoding }) => {
    const column = Object.hasOwn(chunk.columns, name) ? chunk.columns[name] : undefined;
    return column === undefined || column.encoding === writtenAs(encoding) || isEncoderFallback(column) ? [] : [{ planned: encoding, column }];
});

const parses = (doc: string): boolean => {
    try {
        JSON.parse(doc);
        return true;
    } catch {
        return false;
    }
};

afterEach(() => {
    mockedDecode.mockReset().mockImplementation(actual.decodeChunk);
});

describe("fuzzDecoder", () => {

    it("reports a decode failure the decoder does not document", () => {
        mockedDecode.mockImplementation(refusing(new TypeError("Cannot read properties of undefined")));

        expect(new Set(findingsOverSeeds())).toEqual(new Set(["Cannot read properties of undefined"]));
    });

    it.each([
        ["a damaged chunk", new Error("The transferred chunk is damaged: it reports -1 rows.")],
        ["a missing column", new Error("The transferred chunk has no column 'id', which the plan lists.")],
        ["a json document that does not parse", Object.assign(new Error("not json"), { transferJsonColumn: "id" })],
    ])("accepts the documented refusal of %s", (_label, error) => {
        mockedDecode.mockImplementation(refusing(error));

        expect(findingsOverSeeds()).toEqual([]);
    });

    it("reports a refusal that only resembles a documented one", () => {
        mockedDecode.mockImplementation(refusing(new Error("the transferred chunk is damaged")));

        expect(findingsOverSeeds().length).toBeGreaterThan(0);
    });

    it("reports fewer rows than the chunk carries", () => {
        mockedDecode.mockReturnValue([]);

        expect(findingsOverSeeds()).toContainEqual(expect.stringMatching(/^decoded 0 rows from a chunk of [1-9]/));
    });

    it("reports a row that leaves a planned column undefined", () => {
        mockedDecode.mockImplementation((plan, chunk) => rowsOf(plan, chunk, undefined));

        expect(findingsOverSeeds()).toContain("a decoded row does not carry exactly the planned columns, each with a value");
    });

    it("reports a row that is missing a planned column", () => {
        mockedDecode.mockImplementation((_plan, chunk) => Array.from({ length: countOf(chunk) }, () => ({})));

        expect(findingsOverSeeds()).toContain("a decoded row does not carry exactly the planned columns, each with a value");
    });

    it("reports a row that is not an object", () => {
        mockedDecode.mockImplementation((_plan, chunk) => Array.from({ length: countOf(chunk) }, () => null));

        expect(findingsOverSeeds()).toContain("a decoded row does not carry exactly the planned columns, each with a value");
    });

    it("accepts rows that carry every planned column with a value", () => {
        mockedDecode.mockImplementation((plan, chunk) => rowsOf(plan, chunk, null));

        expect(findingsOverSeeds()).toEqual([]);
    });

    it("reports a refusal that only contains a documented one", () => {
        mockedDecode.mockImplementation(refusing(new Error("Wrapped: The transferred chunk is damaged: it reports -1 rows.")));

        expect(findingsOverSeeds().length).toBeGreaterThan(0);
    });

    it("reports a row whose column names only run together into the planned ones", () => {
        mockedDecode.mockImplementation((plan, chunk) =>
            Array.from({ length: countOf(chunk) }, () => ({ [plan.columns.map(column => column.name).join("")]: null })));

        expect(findingsOverSeeds()).toContain("a decoded row does not carry exactly the planned columns, each with a value");
    });
});

describe("fuzzDecoder over the seed corpus", () => {
    it("forges a column of every kind the decoder reads", () => {
        const forged = new Set(decodedOverSeeds().flatMap(forgedIn).map(({ column }) => column.encoding));

        expect(forged).toEqual(new Set(["float64", "date-f64", "boolean-byte", "json", "clone"]));
    });

    it("forges at most one typed column of a chunk", () => {
        expect(decodedOverSeeds().filter(decoded => forgedIn(decoded).filter(({ column }) => column.encoding !== "clone").length > 1)).toEqual([]);
    });

    it("keeps every column under a name the plan lists", () => {
        const stray = decodedOverSeeds().flatMap(({ plan, chunk }) =>
            Object.keys(chunk.columns).filter(name => !plan.columns.some(column => column.name === name)));

        expect(stray).toEqual([]);
    });

    it("forges clone columns of null rows", () => {
        const clones = decodedOverSeeds().flatMap(forgedIn).flatMap(({ column }) => column.encoding === "clone" ? [column.data] : []);

        expect(clones.every(data => data.every(value => value === null))).toBe(true);
    });

    it("forges json documents longer than a short word", () => {
        const docs = decodedOverSeeds().flatMap(forgedIn).flatMap(({ planned, column }) => planned !== "json" && column.encoding === "json" ? [column.doc] : []);

        expect(docs.some(doc => doc.length > 8)).toBe(true);
    });

    it("corrupts planned json documents", () => {
        const corrupted = decodedOverSeeds().flatMap(({ plan, chunk }) => plan.columns.flatMap(({ name, encoding }) => {
            const column = Object.hasOwn(chunk.columns, name) ? chunk.columns[name] : undefined;
            return writtenAs(encoding) === "json" && column?.encoding === "json" && /^\[(null|-?\d)/.test(column.doc) && !parses(column.doc) ? [column.doc] : [];
        }));

        expect(corrupted.length).toBeGreaterThan(0);
    });

    it("damages row counts with a fraction, NaN, infinity and an overflowing count", () => {
        const counts = new Set(decodedOverSeeds().map(({ chunk }) => chunk.rowCount));

        expect([0.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 32 - 1].filter(count => !counts.has(count))).toEqual([]);
    });

    it("plans a column with an empty name", () => {
        expect(decodedOverSeeds().some(({ plan }) => plan.columns.some(column => column.name === ""))).toBe(true);
    });

    it("splits rows past a full chunk into a second chunk", () => {
        const chunksPerSeed = decodedOverSeeds().reduce((counts, { seed }) => counts.set(seed, (counts.get(seed) ?? 0) + 1), new Map<number, number>());

        expect([...chunksPerSeed.values()].some(count => count > 1)).toBe(true);
    });
});
