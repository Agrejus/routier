import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { MemoryPlugin } from '@routier/memory-plugin';
import { logger, uuid } from '@routier/core/utilities';
import { UnsyncedQueue } from './UnsyncedQueue';
import { writeQueueRows } from './__tests__/httpTestKit';

const updateRow = { id: '1', collectionName: 'swrHardening', recordIds: '["a"]', changeKind: 'update', entityJson: '{"id":"a","name":"B"}' };

describe('UnsyncedQueue update payloads', () => {
    let queueStore: MemoryPlugin;
    let queue: UnsyncedQueue;

    beforeEach(() => {
        queueStore = new MemoryPlugin(`payload-queue-${uuid(8)}`);
        queue = new UnsyncedQueue(queueStore);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    const unitPayloads = async () => (await queue.getUnsyncedEntitiesForFlush('swrHardening')).units.map(unit => unit.payload);

    it('sends the trimmed payload a row carries', async () => {
        await writeQueueRows(queueStore, [{ ...updateRow, payloadJson: '{"id":"a"}' }]);

        expect(await unitPayloads()).toEqual([{ id: 'a' }]);
    });

    it('sends the whole entity when a stored payload is not JSON', async () => {
        jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        await writeQueueRows(queueStore, [{ ...updateRow, payloadJson: '{not json' }]);

        expect(await unitPayloads()).toEqual([{ id: 'a', name: 'B' }]);
    });

    it('warns with the row id when a stored payload is not JSON', async () => {
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        await writeQueueRows(queueStore, [{ ...updateRow, payloadJson: '{not json' }]);
        await unitPayloads();

        expect(warn).toHaveBeenCalledWith('[UnsyncedQueue] failed to parse payloadJson; sending the whole entity', { rowId: '1' });
    });
});
