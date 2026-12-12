import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { CHUNK_ROWS, decodeChunk, EncodedChunk, TransferPlan } from "@routier/core/transfer";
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
});
