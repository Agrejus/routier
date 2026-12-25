import { TagCollection } from "@routier/core/collections";

export const copyOfTags = (tags: TagCollection) => {
    const copy = new TagCollection();
    copy.combine(tags);

    return copy;
};

export const settleSentTags = (live: TagCollection | null, sent: TagCollection) => {
    for (const [key, tag] of sent) {
        if (live != null && Object.is(live.get(key), tag)) {
            live.delete(key);
        }
    }

    sent[Symbol.dispose]();
};
