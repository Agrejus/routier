import { describe, expect, it } from "@jest/globals";
import fc from "fast-check";
import { uuidv4 } from "@routier/core";
import { s } from "@routier/core/schema";
import { MemoryPlugin } from "@routier/memory-plugin";
import {
    conjoin,
    conjunctsArbitrary,
    OperandCatalog,
    Predicate,
    QUERY_ROW_CATALOG,
    withSource,
} from "@routier/test-utils/arbitraries/query";
import { DataStore } from "../DataStore";
import { splitTopLevelConjuncts } from "./conjuncts";

const teamSchema = s.define("conjunct_teams", {
    id: s.string().key(),
    region: s.string(),
    size: s.number(),
}).compile();

const memberSchema = s.define("conjunct_members", {
    id: s.string().key(),
    teamId: s.string().nullable(),
    tag: s.string(),
    rank: s.number(),
    level: s.number().nullable(),
}).compile();

type Team = { id: string; region: string; size: number };
type Member = { id: string; teamId: string | null; tag: string; rank: number; level: number | null };
type Pair = readonly [Team, Member];

class Store extends DataStore {
    teams = this.collection(teamSchema).proxy().create();
    members = this.collection(memberSchema).proxy().create();
}

const PAIR_CATALOG: OperandCatalog<Pair> = {
    numbers: [
        { source: "t.size", read: ([team]) => team.size },
        { source: "m.rank", read: ([, member]) => member.rank },
    ],
    nullables: [{ source: "m.level", read: ([, member]) => member.level }],
    strings: [
        { source: "t.region", read: ([team]) => team.region },
        { source: "m.tag", read: ([, member]) => member.tag },
    ],
};

const TEAM_IDS = ["t1", "t2", "t3"];
const WORDS = ["a", "B", "x", "Y"];

const teamsArbitrary = fc.uniqueArray(
    fc.record({ id: fc.constantFrom(...TEAM_IDS), region: fc.constantFrom(...WORDS), size: fc.integer({ min: -2, max: 2 }) }),
    { selector: team => team.id },
);

const membersArbitrary = fc.uniqueArray(
    fc.record({
        id: fc.stringMatching(/^m[0-9]{1,2}$/),
        teamId: fc.option(fc.constantFrom(...TEAM_IDS, "t9"), { nil: null }),
        tag: fc.constantFrom(...WORDS),
        rank: fc.integer({ min: -2, max: 2 }),
        level: fc.option(fc.integer({ min: 0, max: 2 }), { nil: null }),
    }),
    { selector: member => member.id, maxLength: 8 },
);

const permuted = <T>(parts: fc.Arbitrary<T[]>) => parts.chain(items =>
    fc.tuple(fc.constant(items), fc.shuffledSubarray(items, { minLength: items.length, maxLength: items.length })));

const nestedLoop = (teams: readonly Team[], members: readonly Member[]): Pair[] =>
    teams.flatMap(team => members.filter(member => member.teamId === team.id).map((member): Pair => [team, member]));

const labelOf = ([team, member]: Pair) => `${team.id}:${member.id}`;

const joinedLabels = async (store: Store, predicate: Predicate<Pair>): Promise<string[]> => {
    const filter = withSource((pair: Pair) => predicate.test(pair), `([t, m]) => ${predicate.source}`);
    const pairs = await store.teams.join(x => x.members, team => team.id, member => member.teamId).where(filter).toArrayAsync();

    return pairs.map(labelOf).sort();
};

const withStore = async (teams: readonly Team[], members: readonly Member[], run: (store: Store) => Promise<void>) => {
    const store = new Store(new MemoryPlugin(`conjuncts-${uuidv4()}`));

    try {
        await store.teams.addAsync(...teams.map(team => ({ ...team })));
        await store.members.addAsync(...members.map(member => ({ ...member })));
        await store.saveChangesAsync();
        await run(store);
    } finally {
        await store.destroyAsync();
    }
};

describe("splitTopLevelConjuncts", () => {
    it("returns each parenthesised conjunct of a generated filter, in order", () => {
        fc.assert(fc.property(conjunctsArbitrary(QUERY_ROW_CATALOG), parts => {
            expect(splitTopLevelConjuncts(conjoin(parts).source)).toEqual(parts.map(part => `(${part.source})`));
        }));
    });

    it("returns the same conjuncts after they are joined again", () => {
        fc.assert(fc.property(conjunctsArbitrary(QUERY_ROW_CATALOG), parts => {
            const split = splitTopLevelConjuncts(conjoin(parts).source);

            expect(splitTopLevelConjuncts(split.join(" && "))).toEqual(split);
        }));
    });
});

describe("a where over joined pairs", () => {
    it("returns the pairs a nested-loop join and the same filter return", async () => {
        await fc.assert(fc.asyncProperty(teamsArbitrary, membersArbitrary, conjunctsArbitrary(PAIR_CATALOG), async (teams, members, parts) => {
            await withStore(teams, members, async store => {
                const predicate = conjoin(parts);

                expect(await joinedLabels(store, predicate)).toEqual(nestedLoop(teams, members).filter(predicate.test).map(labelOf).sort());
            });
        }));
    });

    it("returns the same pairs whatever the order of the top-level conjuncts", async () => {
        await fc.assert(fc.asyncProperty(teamsArbitrary, membersArbitrary, permuted(conjunctsArbitrary(PAIR_CATALOG)), async (teams, members, [parts, reordered]) => {
            await withStore(teams, members, async store => {
                expect(await joinedLabels(store, conjoin(reordered))).toEqual(await joinedLabels(store, conjoin(parts)));
            });
        }));
    });
});
