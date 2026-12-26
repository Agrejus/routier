import fc from "fast-check";

const ENTRY_POINT_BYTES = [0, 1, 2, 3];

const SOURCES = [
    "x => x.rank > 1",
    "x => x.name === \"Ada\" && x.active",
    "x => x.tags.includes(\"a\") || x.address.city.startsWith(\"O\")",
    "x => !x.active",
    "x => x.born > new Date(\"2020-01-01\")",
    "x => x.name.toLowerCase().endsWith(\"a\")",
    "x => x.rank % 2 === 1",
    "x => x.note == null",
    "x => { return x.rank >= 3; }",
    "function (x) { return x.active === true; }",
    "([x, p]) => x.rank > p.min && x.name === p.name",
    "([x, p]) => p.list.includes(x.rank)",
    "x => (x.address.zip ?? 0) > 100",
    "x => x.rank > 1 ? x.active : !x.active",
    "x => /a+/i.test(x.name)",
    "x => `${x.name}-${x.rank}` === \"Ada-3\"",
    "x => x.address.city",
    "x => ({ n: x.name, r: x.rank * 2 })",
    "x => x.born.getFullYear()",
    "x.rank > 1",
    "x.tags.length === 0 || x.active",
    "",
    "(",
    "\"unterminated",
    "x => x.",
    "x => x[\"name\"] === 'a'",
    "x => x.rank > 0x1F && x.rank < 1e3",
    "x => /* c */ x.active // d",
    "x => x.name === \"é😀\"",
    "x => typeof x.note === \"string\"",
    "x => x.rank >>> 1 > 0",
    `x => ${"!".repeat(200)}x.active`,
    `x => ${"(".repeat(300)}x.rank${")".repeat(300)} > 1`,
    `x => ${Array.from({ length: 60 }, (_, index) => `x.rank !== ${index}`).join(" && ")}`,
];

export const expressionSeeds = (): Buffer[] =>
    SOURCES.flatMap(source => ENTRY_POINT_BYTES.map(entry => Buffer.from([...Buffer.from(source, "utf8"), entry])));

export const decoderSeeds = (): Buffer[] =>
    fc.sample(fc.uint8Array({ maxLength: 1024, size: "max" }), { numRuns: 300, seed: 20261211 }).map(bytes => Buffer.from(bytes));
