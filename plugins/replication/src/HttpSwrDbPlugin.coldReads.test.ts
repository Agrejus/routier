import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { s } from '@routier/core/schema';
import { uuid } from '@routier/core/utilities';
import { MemoryPlugin } from '@routier/memory-plugin';
import { HttpSwrDbPlugin } from './HttpSwrDbPlugin';
import { destroyEvent, installFetchMock, queryPlugin, testSchema } from './__tests__/httpTestKit';

const otherSchema = s.define('swrColdOther', { id: s.string().key().identity(), name: s.string() }).compile();

describe('HttpSwrDbPlugin cold reads', () => {
    let plugin: HttpSwrDbPlugin;

    beforeEach(() => {
        const http = installFetchMock();
        http.respondToGet(call => ({ status: 200, delayMs: 10, body: [{ id: call.url.includes('swrColdOther') ? 'other' : 'mine', name: 'Row' }] }));
        plugin = new HttpSwrDbPlugin(new MemoryPlugin(`swr-${uuid(8)}`), {
            getUrl: collection => `https://api.test/${collection}`,
            unsyncedQueueStore: new MemoryPlugin(`queue-${uuid(8)}`),
            autoSync: false,
        });
    });

    afterEach(async () => {
        await new Promise<void>(resolve => plugin.destroy(destroyEvent(), () => resolve()));
    });

    it('answers two concurrent cold reads of different collections with their own rows', async () => {
        const [mine, other] = await Promise.all([queryPlugin(plugin, testSchema), queryPlugin(plugin, otherSchema)]);

        expect([mine, other]).toEqual([[{ id: 'mine', name: 'Row' }], [{ id: 'other', name: 'Row' }]]);
    });
});
