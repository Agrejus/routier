import { defineChart } from "./chart";

export const doorChart = defineChart({
    id: "door",
    title: "Door",
    code: "tooling/formal/src/charts/fixtures.ts",
    initial: "closed",
    states: ["closed", "open", "locked", "broken"],
    transitions: [
        ["closed", "OPEN", "open"],
        ["open", "CLOSE", "closed"],
        ["closed", "LOCK", "locked"],
        ["locked", "UNLOCK", "closed"],
        ["locked", "KICK", "broken"],
        ["open", "OPEN", "open"],
    ],
});

export const islandChart = defineChart({
    id: "island",
    title: "Island",
    code: "tooling/formal/src/charts/fixtures.ts",
    initial: "shore",
    states: ["shore", "sea", "island"],
    transitions: [
        ["shore", "SWIM", "sea"],
        ["sea", "SWIM", "shore"],
        ["island", "SWIM", "sea"],
    ],
});
