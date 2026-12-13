import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { CloneFiller, createFiller } from './fillers';
import { CHUNK_ROWS, TransferColumn, TransferEncoding } from './types';

afterEach(() => {
    jest.restoreAllMocks();
});

describe('draining a filler', () => {

    it.each<[TransferEncoding, unknown]>([
        ['float64', 1],
        ['date-f64', 0],
        ['boolean-byte', 1],
        ['json', '1'],
        ['json-stringify', 1],
        ['clone', 1],
    ])('gives exactly the requested rows from a %s filler', (encoding, value) => {
        const filler = createFiller(encoding);

        filler.set(0, value);
        filler.set(1, value);

        expect(filler.drain(1)).toHaveLength(1);
    });

    it.each<TransferEncoding>(['json', 'clone'])('holds no row before one is written in a %s filler', (encoding) => {
        expect(createFiller(encoding).drain(1)).toEqual([undefined]);
    });

    it.each<TransferEncoding>(['json', 'clone'])('forgets the previous chunk after a reset of a %s filler', (encoding) => {
        const filler = createFiller(encoding);

        filler.set(0, '1');
        filler.reset();

        expect(filler.drain(1)).toEqual([undefined]);
    });

    it('forgets a json null from the previous chunk after a reset', () => {
        const filler = createFiller('json');

        filler.set(0, null);
        filler.reset();
        filler.set(0, '"x"');

        expect(filler.drain(1)).toEqual(['"x"']);
    });
});

describe('emitting a filler', () => {

    it('emits only the requested rows of a json filler', () => {
        const filler = createFiller('json');

        filler.set(0, '1');
        filler.set(1, '2');

        expect(filler.emit(1, [])).toEqual({ encoding: 'json', doc: '[1]' });
    });

    it('emits only the requested rows of a clone filler', () => {
        const filler = new CloneFiller();

        filler.set(0, 'a');
        filler.set(1, 'b');

        expect(filler.emit(1)).toEqual({ encoding: 'clone', data: ['a'] });
    });

    it('hands over the null bitmap of a full chunk without copying it', () => {
        const filler = createFiller('float64');
        const slice = jest.spyOn(Uint8Array.prototype, 'slice');

        filler.emit(CHUNK_ROWS, []);

        expect(slice).not.toHaveBeenCalled();
    });
});

describe('setting a value', () => {

    it('accepts any value into a clone filler', () => {
        expect(new CloneFiller().set(0, Symbol('anything'))).toBe(true);
    });

    it('refuses a date value that is neither a Date, a number nor text, even when its text parses', () => {
        expect(createFiller('date-f64').set(0, ['2020-01-01'])).toBe(false);
    });
});

describe('creating a filler', () => {

    it('refuses an encoding it does not know', () => {
        const column: TransferColumn = { name: 'a', encoding: 'float64' };

        Reflect.set(column, 'encoding', 'bitmap');

        expect(() => createFiller(column.encoding)).toThrow("transfer encoding 'bitmap' is not supported");
    });
});
