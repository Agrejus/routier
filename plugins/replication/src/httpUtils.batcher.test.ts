import { describe, expect, it } from '@jest/globals';
import { JsonWriteBatcher } from './httpUtils';

type Meta = { opIds?: { adds?: string[]; updates?: string[]; removes?: string[] }; supersededOpIds?: string[] };

const body = (updates: string[], meta?: Meta) => JSON.stringify({ updates: updates.map((id) => ({ id })), ...(meta == null ? {} : { meta }) });

const merged = async (bodies: string[]): Promise<{ updates: unknown[]; meta?: Meta }> => {
    const batcher = new JsonWriteBatcher(1);
    const sent: string[] = [];
    const send = async (sentBody: string) => {
        sent.push(sentBody);
        return null;
    };

    await Promise.all(bodies.map((each) => batcher.enqueue('url', each, send)));

    return JSON.parse(sent[0] ?? '{}');
};

describe('JsonWriteBatcher superseded opIds', () => {
    it('unions the superseded opIds of every merged body', async () => {
        const result = await merged([
            body(['a'], { opIds: { updates: ['op-a'] }, supersededOpIds: ['old-a'] }),
            body(['b'], { opIds: { updates: ['op-b'] }, supersededOpIds: ['old-b', 'old-a'] }),
        ]);

        expect(result.meta).toEqual({ opIds: { adds: [], updates: ['op-a', 'op-b'], removes: [] }, supersededOpIds: ['old-a', 'old-b'] });
    });

    it('keeps the list from one body when the others supersede nothing', async () => {
        const result = await merged([
            body(['a'], { opIds: { updates: ['op-a'] } }),
            body(['b'], { opIds: { updates: ['op-b'] }, supersededOpIds: ['old-b'] }),
        ]);

        expect(result.meta?.supersededOpIds).toEqual(['old-b']);
    });

    it('adds no superseded list when no body has one', async () => {
        const result = await merged([body(['a'], { opIds: { updates: ['op-a'] } }), body(['b'], { opIds: { updates: ['op-b'] } })]);

        expect(result.meta).toEqual({ opIds: { adds: [], updates: ['op-a', 'op-b'], removes: [] } });
    });

    it('adds no meta at all when no body carries opIds', async () => {
        const result = await merged([body(['a']), body(['b'])]);

        expect([result.updates, result.meta]).toEqual([[{ id: 'a' }, { id: 'b' }], undefined]);
    });

    it('forwards a single body byte for byte', async () => {
        const only = body(['a'], { opIds: { updates: ['op-a'] }, supersededOpIds: ['old-a'] });

        expect(JSON.stringify(await merged([only]))).toBe(only);
    });
});
