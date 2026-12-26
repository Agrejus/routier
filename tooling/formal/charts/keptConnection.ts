import { defineChart } from "../src/charts/chart";

export const keptConnectionChart = defineChart({
    id: "keptConnection",
    title: "Kept SQLite connection",
    code: "plugins/sqlite/src/connections.ts",
    initial: "closed",
    states: ["closed", "opening", "open", "idle", "closing", "draining"],
    transitions: [
        ["closed", "USE", "opening"],
        ["closed", "CLOSE", "closed"],
        ["opening", "OPENED", "open"],
        ["opening", "OPEN_FAILED", "closed"],
        ["open", "FINISH", "idle"],
        ["open", "FAIL", "idle"],
        ["open", "CLOSE", "draining"],
        ["idle", "USE", "open"],
        ["idle", "IDLE_TIMEOUT", "closing"],
        ["idle", "CLOSE", "closing"],
        ["closing", "CLOSED", "closed"],
        ["closing", "USE", "opening"],
        ["draining", "FINISH", "closing"],
    ],
});
