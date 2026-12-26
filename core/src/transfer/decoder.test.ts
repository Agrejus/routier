import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ChunkEncoder } from './ChunkEncoder';
import { clearDecoderCache, decodeChunk } from './decoder';
import { TransferPlan, TRANSFER_VERSION } from './types';

const NativeFunction = globalThis.Function;

const layout = (index: number): TransferPlan => ({
    version: TRANSFER_VERSION,
    columns: [{ name: `c${index}`, encoding: 'float64' }],
});

const decodeOne = (subject: TransferPlan): unknown[] => {
    const encoder = new ChunkEncoder(subject);

    encoder.appendRow([1]);

    return decodeChunk(subject, encoder.take().payload);
};

const countCompilations = (): { readonly count: () => number } => {
    let compiled = 0;

    globalThis.Function = new Proxy(NativeFunction, {
        construct(target, args: string[], newTarget) {
            compiled += 1;
            return Reflect.construct(target, args, newTarget);
        },
    });

    return { count: () => compiled };
};

const compilationsFor = (indexes: readonly number[]): number => {
    const compilations = countCompilations();

    indexes.forEach(index => decodeOne(layout(index)));

    return compilations.count();
};

const range = (from: number, to: number): number[] => Array.from({ length: to - from }, (_, i) => from + i);

const blockEval = (): void => {
    const block = (): never => {
        throw new EvalError('eval is blocked');
    };

    globalThis.Function = new Proxy(NativeFunction, { apply: block, construct: block });
};

beforeEach(() => {
    clearDecoderCache();
});

afterEach(() => {
    globalThis.Function = NativeFunction;
});

describe('the decoder cache', () => {

    it('compiles a layout once however often it is decoded', () => {
        expect(compilationsFor([0, 0, 0])).toBe(1);
    });

    it('holds 64 layouts without compiling any of them again', () => {
        compilationsFor(range(0, 64));

        expect(compilationsFor(range(0, 64))).toBe(0);
    });

    it('compiles the least recently used layout again once a 65th layout arrives', () => {
        compilationsFor(range(0, 65));

        expect(compilationsFor([0])).toBe(1);
    });

    it('keeps a layout decoded again recently when a 65th layout arrives', () => {
        compilationsFor([...range(0, 64), 0, 64]);

        expect(compilationsFor([0])).toBe(0);
    });

    it('compiles every layout again after it is cleared', () => {
        compilationsFor([0]);
        clearDecoderCache();

        expect(compilationsFor([0])).toBe(1);
    });
});

describe('a json document that does not parse', () => {

    const subject: TransferPlan = { version: TRANSFER_VERSION, columns: [{ name: 'meta', encoding: 'json' }] };

    const decodeText = (text: string): (() => unknown[]) => {
        const encoder = new ChunkEncoder(subject);

        encoder.appendRow([text]);

        const chunk = encoder.take().payload;

        return () => decodeChunk(subject, chunk);
    };

    const parseFailure = (doc: string): string => {
        try {
            JSON.parse(doc);
        } catch (error) {
            return error instanceof Error ? error.message : String(error);
        }

        return '';
    };

    it('names the column in the message', () => {
        expect(decodeText('not json')).toThrow("The transferred JSON document for column 'meta' did not parse");
    });

    it('carries the parser message as its cause', () => {
        expect(decodeText('not json')).toThrow(`Cause: ${parseFailure('[not json]')}`);
    });
});

describe('generated functions support', () => {

    it('answers false when the environment blocks generated functions', async () => {
        await jest.isolateModulesAsync(async () => {
            const isolated = await import('./decoder');

            blockEval();

            expect(isolated.isTransferCodecSupported()).toBe(false);
        });
    });

    it('keeps its first answer for the life of the module', async () => {
        await jest.isolateModulesAsync(async () => {
            const isolated = await import('./decoder');

            isolated.isTransferCodecSupported();
            blockEval();

            expect(isolated.isTransferCodecSupported()).toBe(true);
        });
    });
});
