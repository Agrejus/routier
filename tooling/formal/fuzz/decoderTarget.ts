import { FuzzedDataProvider } from "@jazzer.js/core/dist/FuzzedDataProvider";
import {
    ChunkEncoder,
    CHUNK_ROWS,
    decodeChunk,
    EncodedChunk,
    EncodedColumn,
    isTransferJsonError,
    nullByteLength,
    TransferEncoding,
    TransferPlan,
    TRANSFER_VERSION,
} from "@routier/core/transfer";

type Value = number | string | boolean | bigint | Date | null;
type Damage = (provider: FuzzedDataProvider, chunk: EncodedChunk) => EncodedChunk;

const ENCODINGS: TransferEncoding[] = ["float64", "date-f64", "boolean-byte", "json", "json-stringify", "clone"];
const NAMES = ["id", "name", "__proto__", "constructor", "toString", "a b", "\"", ""];
const ROW_COUNTS = [0, 1, 2, 7, 8, 9, CHUNK_ROWS - 1, CHUNK_ROWS, CHUNK_ROWS + 1];
const DAMAGED_ROW_COUNTS = [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, CHUNK_ROWS + 1, 2 ** 32 - 1];
const MAX_PATTERN_ROWS = 8;
const MAX_TEXT = 32;
const CONTROL_BYTES = 32;
const DOCUMENTED_REFUSAL = /^The transferred chunk (has no column|is damaged)/;

const VALUES: ((provider: FuzzedDataProvider) => Value)[] = [
    provider => provider.consumeDouble(),
    provider => provider.consumeIntegralInRange(0, 1),
    provider => provider.consumeBoolean(),
    provider => provider.consumeString(MAX_TEXT),
    () => null,
    provider => new Date(provider.consumeDouble()),
    provider => JSON.stringify(provider.consumeString(MAX_TEXT)),
    provider => BigInt(provider.consumeIntegral(4, true)),
];

const valueFrom = (provider: FuzzedDataProvider): Value => provider.pickValue(VALUES)(provider);

const planFrom = (provider: FuzzedDataProvider): TransferPlan => {
    const names = provider.pickValues(NAMES, provider.consumeIntegralInRange(1, 4));

    return {
        version: TRANSFER_VERSION,
        columns: names.map(name => ({ name, encoding: provider.pickValue(ENCODINGS) })),
    };
};

const encode = (provider: FuzzedDataProvider, plan: TransferPlan, count: number): EncodedChunk[] => {
    const pattern = Array.from({ length: provider.consumeIntegralInRange(1, MAX_PATTERN_ROWS) }, () =>
        plan.columns.map(() => valueFrom(provider)));
    const encoder = new ChunkEncoder(plan);
    const chunks: EncodedChunk[] = [];

    for (let index = 0; index < count; index++) {
        if (encoder.isFull) {
            chunks.push(encoder.take().payload);
        }

        encoder.appendRow(pattern[index % pattern.length]);
    }

    chunks.push(encoder.take().payload);

    return chunks;
};

const forgedColumn = (provider: FuzzedDataProvider): EncodedColumn => {
    const kind = provider.consumeIntegralInRange(0, 4);
    const length = provider.consumeIntegralInRange(0, CHUNK_ROWS + 1);
    const nulls = new Uint8Array(provider.consumeBoolean() ? nullByteLength(length) : provider.consumeIntegralInRange(0, 600));

    if (kind === 0) {
        return { encoding: "float64", data: new Float64Array(length), nulls };
    }

    if (kind === 1) {
        return { encoding: "date-f64", data: new Float64Array(length), nulls };
    }

    if (kind === 2) {
        return { encoding: "boolean-byte", data: new Uint8Array(length), nulls };
    }

    return kind === 3
        ? { encoding: "json", doc: provider.consumeString(MAX_TEXT * 4) }
        : { encoding: "clone", data: Array.from({ length }, () => null) };
};

const rebuilt = (chunk: EncodedChunk, rowCount: number, entries: [string, EncodedColumn][]): EncodedChunk =>
    ({ version: chunk.version, rowCount, columns: Object.fromEntries(entries) });

const entriesOf = (chunk: EncodedChunk): [string, EncodedColumn][] => Object.entries(chunk.columns);

const corruptedText = (provider: FuzzedDataProvider, text: string): string => {
    const at = provider.consumeIntegralInRange(0, text.length);

    return provider.consumeBoolean()
        ? text.slice(0, at)
        : `${text.slice(0, at)}${provider.consumeString(4)}${text.slice(at + 1)}`;
};

const DAMAGES: Damage[] = [
    (_provider, chunk) => chunk,
    (provider, chunk) => rebuilt(chunk, provider.pickValue([...DAMAGED_ROW_COUNTS, chunk.rowCount + 1, chunk.rowCount - 1]), entriesOf(chunk)),
    (provider, chunk) => {
        const entries = entriesOf(chunk);

        entries.splice(provider.consumeIntegralInRange(0, entries.length - 1), 1);

        return rebuilt(chunk, chunk.rowCount, entries);
    },
    (provider, chunk) => {
        const entries = entriesOf(chunk);
        const at = provider.consumeIntegralInRange(0, entries.length - 1);

        return rebuilt(chunk, chunk.rowCount, entries.map(([name, column], index) => [name, index === at ? forgedColumn(provider) : column]));
    },
    (provider, chunk) => rebuilt(chunk, chunk.rowCount, entriesOf(chunk).map(([name, column]) =>
        [name, column.encoding === "json" ? { encoding: "json", doc: corruptedText(provider, column.doc) } : column])),
];

const decodeOrRefuse = (plan: TransferPlan, chunk: EncodedChunk) => {
    try {
        return decodeChunk(plan, chunk);
    } catch (error) {
        if (isTransferJsonError(error) || (error instanceof Error && DOCUMENTED_REFUSAL.test(error.message))) {
            return null;
        }

        throw error;
    }
};

const SEPARATOR = "\u0000";

const isComplete = <Row>(row: Row, names: string): boolean =>
    typeof row === "object"
    && row !== null
    && Object.keys(row).join(SEPARATOR) === names
    && Object.values(row).includes(undefined) === false;

const assertRows = <Row>(plan: TransferPlan, chunk: EncodedChunk, rows: readonly Row[]): void => {
    const names = plan.columns.map(column => column.name).join(SEPARATOR);

    if (rows.length !== chunk.rowCount) {
        throw new Error(`decoded ${rows.length} rows from a chunk of ${chunk.rowCount}`);
    }

    if (rows.every(row => isComplete(row, names)) === false) {
        throw new Error("a decoded row does not carry exactly the planned columns, each with a value");
    }
};

export const fuzzDecoder = (data: Buffer): void => {
    const control = new FuzzedDataProvider(data.subarray(0, CONTROL_BYTES));
    const plan = planFrom(control);
    const count = control.pickValue(ROW_COUNTS);
    const damage = control.pickValue(DAMAGES);

    for (const chunk of encode(new FuzzedDataProvider(data.subarray(CONTROL_BYTES)), plan, count)) {
        const subject = damage(control, chunk);
        const rows = decodeOrRefuse(plan, subject);

        if (rows != null) {
            assertRows(plan, subject, rows);
        }
    }
};
