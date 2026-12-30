import { describe, expect, it } from '@jest/globals';
import { TagCollection } from '@routier/core/collections';
import { copyOfTags, settleSentTags } from './sentTags';

const tagged = (...entries: [object, string][]) => {
    const tags = new TagCollection();

    for (const [key, tag] of entries) {
        tags.set(key, tag);
    }

    return tags;
};

describe('copyOfTags', () => {
    it('holds the same tags', () => {
        const row = {};

        expect([...copyOfTags(tagged([row, 'a']))]).toEqual([[row, 'a']]);
    });

    it('does not see a tag given afterwards', () => {
        const live = tagged();
        const copy = copyOfTags(live);
        live.set({}, 'later');

        expect(copy.size).toBe(0);
    });
});

describe('settleSentTags', () => {
    it('drops a tag the save sent', () => {
        const row = {};
        const live = tagged([row, 'a']);

        settleSentTags(live, copyOfTags(live));

        expect(live.size).toBe(0);
    });

    it('keeps a tag given after the save took its tags', () => {
        const row = {};
        const live = tagged();
        const sent = copyOfTags(live);
        live.set(row, 'later');

        settleSentTags(live, sent);

        expect([...live]).toEqual([[row, 'later']]);
    });

    it('keeps a tag given to a sent row again with a new value', () => {
        const row = {};
        const live = tagged([row, 'a']);
        const sent = copyOfTags(live);
        live.set(row, 'b');

        settleSentTags(live, sent);

        expect([...live]).toEqual([[row, 'b']]);
    });

    it('empties the sent tags', () => {
        const sent = tagged([{}, 'a']);

        settleSentTags(tagged(), sent);

        expect(sent.size).toBe(0);
    });

    it('empties the sent tags with no live tags', () => {
        const sent = tagged([{}, 'a']);

        settleSentTags(null, sent);

        expect(sent.size).toBe(0);
    });
});
