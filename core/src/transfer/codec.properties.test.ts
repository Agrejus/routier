import { beforeEach, describe, expect, it } from '@jest/globals';
import fc from 'fast-check';
import { ChunkEncoder } from './ChunkEncoder';
import { clearDecoderCache, decodeChunk, isTransferJsonError } from './decoder';
import {
    CHUNK_ROWS,
    EncodedChunk,
    EncodedTransfer,
    TransferColumn,
    TransferEncoding,
    TransferPlan,
    TRANSFER_VERSION,
} from './types';

type Value = fc.JsonValue | Date | bigint | undefined;
type Cell = { readonly input: Value; readonly expected: Value };
type Row = readonly Cell[];
type TypedEncoding = Exclude<TransferEncoding, 'clone'>;
type Scenario = { readonly plan: TransferPlan; readonly rows: readonly Row[] };
type Misfit = { readonly at: number; readonly value: Value };
type MisfitScenario = Scenario & { readonly misfits: readonly (Misfit | null)[] };

const MAX_EPOCH = 8.64e15;
const ENCODINGS: readonly TransferEncoding[] = ['float64', 'date-f64', 'boolean-byte', 'json', 'json-stringify', 'clone'];
const SPECIAL_NAMES = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'a b', '"', '\\', ''];
const BOUNDARY_ROWS = [0, 1, 7, 8, 9, CHUNK_ROWS - 1, CHUNK_ROWS, CHUNK_ROWS + 1, 2 * CHUNK_ROWS, 2 * CHUNK_ROWS + 1];
const CHUNK_STARTS = [0, CHUNK_ROWS - 1, CHUNK_ROWS, CHUNK_ROWS + 1];

const same = (value: Value): Cell => ({ input: value, expected: value });

const nullCell = (encoding: TransferEncoding): fc.Arbitrary<Cell> =>
    encoding === 'clone'
        ? fc.constant(same(null))
        : fc.constantFrom<Value>(null, undefined).map((input): Cell => ({ input, expected: null }));

const dateCell: fc.Arbitrary<Cell> = fc.oneof(
    fc.date({ noInvalidDate: true }).map(date => ({ input: date, expected: new Date(date.getTime()) })),
    fc.date({ noInvalidDate: true }).map(date => ({ input: date.toISOString(), expected: new Date(date.getTime()) })),
    fc.double({ min: -MAX_EPOCH, max: MAX_EPOCH, noNaN: true }).map(epoch => ({ input: epoch, expected: new Date(epoch) })),
);

const canonical = (value: fc.JsonValue): fc.JsonValue => {
    if (Array.isArray(value)) {
        return value.map(canonical);
    }

    if (value !== null && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).flatMap(([key, inner]) => inner === undefined ? [] : [[key, canonical(inner)]]));
    }

    return value === 0 ? 0 : value;
};

const jsonValue = fc.jsonValue().map(canonical);

const FITTING: Record<TransferEncoding, fc.Arbitrary<Cell>> = {
    'float64': fc.double().map(same),
    'date-f64': dateCell,
    'boolean-byte': fc.oneof(fc.boolean(), fc.constantFrom(0, 1)).map(input => ({ input, expected: input === true || input === 1 })),
    'json': jsonValue.map(value => ({ input: JSON.stringify(value), expected: value })),
    'json-stringify': jsonValue.map(same),
    'clone': fc.oneof(fc.string(), fc.double(), fc.boolean(), fc.array(fc.integer())).map(same),
};

const outOfRangeEpoch: fc.Arbitrary<Value> = fc.oneof(
    fc.double({ min: MAX_EPOCH, noNaN: true }).filter(epoch => epoch > MAX_EPOCH),
    fc.double({ max: -MAX_EPOCH, noNaN: true }).filter(epoch => epoch < -MAX_EPOCH),
    fc.constant(Number.NaN),
);

const MISFIT: Record<TypedEncoding, fc.Arbitrary<Value>> = {
    'float64': fc.oneof(fc.string(), fc.bigInt(), fc.boolean()),
    'date-f64': fc.oneof(fc.constant(new Date(Number.NaN)), fc.constantFrom('not a date', ''), fc.boolean(), outOfRangeEpoch),
    'boolean-byte': fc.oneof(fc.integer().filter(value => value !== 0 && value !== 1), fc.string()),
    'json': fc.oneof(fc.double(), fc.boolean(), fc.array(jsonValue)),
    'json-stringify': fc.bigInt(),
};

const isJson = (text: string): boolean => {
    try {
        JSON.parse(text);
        return true;
    } catch {
        return false;
    }
};

const notJsonText: fc.Arbitrary<string> = fc.oneof(
    fc.string(),
    fc.array(fc.json(), { minLength: 2, maxLength: 3 }).map(parts => parts.join(',')),
    fc.json().chain(text => fc.nat({ max: text.length }).map(end => text.slice(0, end))),
    fc.constantFrom(']', '[', '"', '1,2', '', '1]', '[1'),
).filter(text => isJson(text) === false);

const cellFor = (encoding: TransferEncoding): fc.Arbitrary<Cell> =>
    fc.oneof({ arbitrary: FITTING[encoding], weight: 4 }, { arbitrary: nullCell(encoding), weight: 1 });

const planArbitrary: fc.Arbitrary<TransferPlan> = fc.uniqueArray(
    fc.record({
        name: fc.oneof(fc.constantFrom(...SPECIAL_NAMES), fc.string({ maxLength: 8 })),
        encoding: fc.constantFrom(...ENCODINGS),
    }),
    { minLength: 1, maxLength: 4, selector: column => column.name },
).map((columns): TransferPlan => ({ version: TRANSFER_VERSION, columns }));

const rowFor = (plan: TransferPlan): fc.Arbitrary<Row> => fc.tuple(...plan.columns.map(column => cellFor(column.encoding)));

const cycle = <T>(pattern: readonly T[], count: number): T[] =>
    Array.from({ length: count }, (_, index) => pattern[index % pattern.length]);

const scenarioWith = (counts: fc.Arbitrary<number>): fc.Arbitrary<Scenario> =>
    planArbitrary.chain(plan => fc
        .record({ pattern: fc.array(rowFor(plan), { minLength: 1, maxLength: 6 }), count: counts })
        .map(({ pattern, count }) => ({ plan, rows: cycle(pattern, count) })));

const scenario = scenarioWith(fc.oneof(fc.constantFrom(...BOUNDARY_ROWS), fc.nat({ max: 40 })));

const misfitFor = (encoding: TransferEncoding, count: number): fc.Arbitrary<Misfit | null> => {
    if (encoding === 'clone') {
        return fc.constant(null);
    }

    const at = fc.oneof(fc.nat({ max: count - 1 }), fc.constantFrom(...CHUNK_STARTS).map(start => Math.min(start, count - 1)));

    return fc.option(fc.record({ at, value: MISFIT[encoding] }), { nil: null });
};

const withMisfits = (rows: readonly Row[], misfits: readonly (Misfit | null)[]): Row[] =>
    rows.map((row, index) => row.map((cell, column) => {
        const misfit = misfits[column];

        return misfit != null && misfit.at === index ? same(misfit.value) : cell;
    }));

const misfitScenario: fc.Arbitrary<MisfitScenario> = scenarioWith(fc.constantFrom(...BOUNDARY_ROWS.filter(count => count > 0)))
    .chain(({ plan, rows }) => fc
        .tuple(...plan.columns.map(column => misfitFor(column.encoding, rows.length)))
        .map(misfits => ({ plan, misfits, rows: withMisfits(rows, misfits) })));

const encodeWith = (plan: TransferPlan, count: number, append: (encoder: ChunkEncoder, index: number) => void): EncodedTransfer[] => {
    const encoder = new ChunkEncoder(plan);
    const transfers: EncodedTransfer[] = [];

    for (let index = 0; index < count; index++) {
        if (encoder.isFull) {
            transfers.push(encoder.take());
        }

        append(encoder, index);
    }

    transfers.push(encoder.take());

    return transfers;
};

const encodeRows = (plan: TransferPlan, rows: readonly Row[]): EncodedTransfer[] =>
    encodeWith(plan, rows.length, (encoder, index) => encoder.appendRow(rows[index].map(cell => cell.input)));

const decodeAll = (plan: TransferPlan, chunks: readonly EncodedChunk[]) =>
    chunks.flatMap(chunk => decodeChunk(plan, chunk));

const asObject = (plan: TransferPlan, values: readonly Value[]) =>
    Object.fromEntries(plan.columns.map((column, index) => [column.name, values[index]]));

const shaped = (plan: TransferPlan, rows: readonly Row[]) =>
    rows.map(row => asObject(plan, row.map(cell => cell.expected)));

const chunkSizes = (count: number): number[] =>
    count === 0
        ? [0]
        : Array.from({ length: Math.ceil(count / CHUNK_ROWS) }, (_, chunk) => Math.min(CHUNK_ROWS, count - chunk * CHUNK_ROWS));

const isTyped = (encoding: TransferEncoding): boolean =>
    encoding === 'float64' || encoding === 'date-f64' || encoding === 'boolean-byte';

const typedColumnCount = (chunk: EncodedChunk): number =>
    Object.values(chunk.columns).filter(column => isTyped(column.encoding)).length;

const transported = (transfer: EncodedTransfer): EncodedChunk =>
    structuredClone(transfer.payload, {
        transfer: transfer.transferables.filter((buffer): buffer is ArrayBuffer => buffer instanceof ArrayBuffer),
    });

const chunkStart = (index: number): number => index - (index % CHUNK_ROWS);

const drained = (encoding: TransferEncoding, cell: Cell): Value => {
    if (cell.input == null) {
        return null;
    }

    if (encoding === 'boolean-byte') {
        return cell.expected === true ? 1 : 0;
    }

    return encoding === 'json' ? cell.input : cell.expected;
};

const modelValue = (encoding: TransferEncoding, misfit: Misfit | null, cell: Cell, index: number): Value => {
    if (misfit == null || index < chunkStart(misfit.at)) {
        return cell.expected;
    }

    return index < misfit.at ? drained(encoding, cell) : cell.input;
};

const modelRows = ({ plan, rows, misfits }: MisfitScenario) =>
    rows.map((row, index) => asObject(plan, row.map((cell, column) =>
        modelValue(plan.columns[column].encoding, misfits[column] ?? null, cell, index))));

const wireEncoding = (encoding: TransferEncoding): TransferEncoding =>
    encoding === 'json-stringify' ? 'json' : encoding;

const modelTags = ({ plan, misfits }: MisfitScenario, chunk: number): TransferEncoding[] =>
    plan.columns.map((column, index) => {
        const misfit = misfits[index];

        return misfit != null && misfit.at < (chunk + 1) * CHUNK_ROWS ? 'clone' : wireEncoding(column.encoding);
    });

const tagsOf = (plan: TransferPlan, chunk: EncodedChunk): TransferEncoding[] =>
    plan.columns.map(column => chunk.columns[column.name].encoding);

const jsonColumnOf = (decode: () => void): string | null => {
    try {
        decode();
        return null;
    } catch (error) {
        return isTransferJsonError(error) ? error.transferJsonColumn : null;
    }
};

const expectSameRows = <Actual, Expected>(actual: readonly Actual[], expected: readonly Expected[]): void => {
    const index = actual.findIndex((row, position) => fc.stringify(row) !== fc.stringify(expected[position]));

    expect(actual.length).toBe(expected.length);
    expect(index === -1 ? null : { index, row: actual[index] }).toEqual(index === -1 ? null : { index, row: expected[index] });
};

const textPlan: TransferPlan = {
    version: TRANSFER_VERSION,
    columns: [{ name: 'meta', encoding: 'json' }, { name: 'id', encoding: 'float64' }],
};

const oneRow = (column: TransferColumn, value: Value): { plan: TransferPlan; payload: EncodedChunk } => {
    const plan: TransferPlan = { version: TRANSFER_VERSION, columns: [column] };
    const encoder = new ChunkEncoder(plan);

    encoder.appendRow([value]);

    return { plan, payload: encoder.take().payload };
};

beforeEach(() => {
    clearDecoderCache();
});

describe('transfer codec properties', () => {

    it('decodes every row to its final shape, across chunk boundaries and for zero rows', () => {
        fc.assert(fc.property(scenario, ({ plan, rows }) => {
            const transfers = encodeRows(plan, rows);

            expect(transfers.map(transfer => transfer.payload.rowCount)).toEqual(chunkSizes(rows.length));
            expectSameRows(decodeAll(plan, transfers.map(transfer => transfer.payload)), shaped(plan, rows));
        }));
    });

    it('decodes the same rows after a transport transfers every typed buffer', () => {
        fc.assert(fc.property(scenario, ({ plan, rows }) => {
            const transfers = encodeRows(plan, rows);

            expect(transfers.map(transfer => transfer.transferables.length))
                .toEqual(transfers.map(transfer => 2 * typedColumnCount(transfer.payload)));
            expectSameRows(decodeAll(plan, transfers.map(transported)), shaped(plan, rows));
        }));
    });

    it('reads records by name as it reads rows by position, with an absent field as null', () => {
        const withMask = scenario.chain(subject => fc
            .array(fc.boolean(), { minLength: subject.plan.columns.length, maxLength: subject.plan.columns.length })
            .map(present => ({ ...subject, present })));

        fc.assert(fc.property(withMask, ({ plan, rows, present }) => {
            const records = rows.map(row => Object.fromEntries(plan.columns
                .flatMap((column, index) => present[index] ? [[column.name, row[index].input]] : [])));
            const transfers = encodeWith(plan, records.length, (encoder, index) => encoder.appendRecord(records[index]));
            const expected = rows.map(row => asObject(plan, row.map((cell, index) => present[index] ? cell.expected : null)));

            expectSameRows(decodeAll(plan, transfers.map(transfer => transfer.payload)), expected);
        }));
    });

    it('sends a column to clone from the chunk of its first misfit and keeps every value', () => {
        fc.assert(fc.property(misfitScenario, subject => {
            const chunks = encodeRows(subject.plan, subject.rows).map(transfer => transfer.payload);

            expect(chunks.map(chunk => tagsOf(subject.plan, chunk))).toEqual(chunks.map((_, index) => modelTags(subject, index)));
            expectSameRows(decodeAll(subject.plan, chunks), modelRows(subject));
        }));
    });

    it('reports a json column holding one text that is not JSON, rather than shifting rows', () => {
        const texts = fc.record({
            valid: fc.array(jsonValue.map(value => JSON.stringify(value)), { maxLength: 12 }),
            invalid: notJsonText,
            at: fc.nat(),
        });

        fc.assert(fc.property(texts, ({ valid, invalid, at }) => {
            const position = at % (valid.length + 1);
            const column = [...valid.slice(0, position), invalid, ...valid.slice(position)];
            const encoder = new ChunkEncoder(textPlan);

            column.forEach((text, index) => encoder.appendRow([text, index]));

            const payload = encoder.take().payload;

            expect(jsonColumnOf(() => decodeChunk(textPlan, payload))).toBe('meta');
        }));
    });
});

describe('transfer codec regressions', () => {

    it('reports a json text holding two values instead of moving one into the next row', () => {
        const encoder = new ChunkEncoder(textPlan);

        encoder.appendRow(['1,2', 1]);
        encoder.appendRow(['{"a":1}', 2]);

        const payload = encoder.take().payload;

        expect(jsonColumnOf(() => decodeChunk(textPlan, payload))).toBe('meta');
        expect(() => decodeChunk(textPlan, payload)).toThrow('Cause: the document does not hold one value per row for 2 rows');
    });

    it.each([1e300, -1e300, MAX_EPOCH + 1])('sends the epoch %d, which no Date can hold, to clone with its raw value', (epoch) => {
        const { plan, payload } = oneRow({ name: 'at', encoding: 'date-f64' }, epoch);

        expect(payload.columns.at.encoding).toBe('clone');
        expect(decodeChunk(plan, payload)).toEqual([{ at: epoch }]);
    });

    it('keeps the largest epoch a Date can hold in date-f64', () => {
        const plan: TransferPlan = { version: TRANSFER_VERSION, columns: [{ name: 'at', encoding: 'date-f64' }] };
        const encoder = new ChunkEncoder(plan);

        encoder.appendRow([MAX_EPOCH]);
        encoder.appendRow([-MAX_EPOCH]);

        const payload = encoder.take().payload;

        expect(payload.columns.at.encoding).toBe('date-f64');
        expect(decodeChunk(plan, payload)).toEqual([{ at: new Date(MAX_EPOCH) }, { at: new Date(-MAX_EPOCH) }]);
    });

    it.each([-1, 0.5, Number.NaN, CHUNK_ROWS + 1])('refuses a damaged chunk that reports %d rows', (rowCount) => {
        const { plan, payload } = oneRow({ name: 'id', encoding: 'float64' }, 1);

        expect(() => decodeChunk(plan, { ...payload, rowCount })).toThrow(`The transferred chunk is damaged: it reports ${rowCount} rows.`);
    });

    it.each<[TransferEncoding, Value]>([['float64', 1], ['clone', 'a']])('refuses a damaged %s column holding fewer values than the chunk has rows', (encoding, value) => {
        const { plan, payload } = oneRow({ name: 'id', encoding }, value);

        expect(() => decodeChunk(plan, { ...payload, rowCount: 2 }))
            .toThrow("The transferred chunk is damaged: column 'id' carries 1 values for 2 rows.");
    });

    it('refuses a damaged typed column whose null bitmap does not fit the rows', () => {
        const { plan, payload } = oneRow({ name: 'id', encoding: 'float64' }, 1);
        const columns = { id: { encoding: 'float64' as const, data: new Float64Array(1), nulls: new Uint8Array(2) } };

        expect(() => decodeChunk(plan, { ...payload, columns }))
            .toThrow("The transferred chunk is damaged: column 'id' carries 2 null bitmap bytes for 1 rows.");
    });

    it('reports a json document that is not an array as a json error', () => {
        const { plan, payload } = oneRow({ name: 'meta', encoding: 'json' }, '1');
        const columns = { meta: { encoding: 'json' as const, doc: 'null' } };

        expect(jsonColumnOf(() => decodeChunk(plan, { ...payload, columns }))).toBe('meta');
    });
});
