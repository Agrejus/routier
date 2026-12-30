import { defineChart } from "../src/charts/chart";

export const queuedChangeChart = defineChart({
    id: "queuedChange",
    title: "Queued change",
    code: "plugins/replication/src/UnsyncedQueue.ts",
    initial: "idle",
    states: ["idle", "queued", "sending", "retrying", "superseded", "deadLettered", "confirmed", "retired"],
    transitions: [
        ["idle", "ENQUEUE", "queued"],
        ["queued", "EDIT", "queued"],
        ["queued", "FLUSH", "sending"],
        ["queued", "RETIRE", "retired"],
        ["sending", "CONFIRM", "confirmed"],
        ["sending", "FAIL", "retrying"],
        ["sending", "REJECT", "deadLettered"],
        ["sending", "EDIT", "superseded"],
        ["superseded", "EDIT", "superseded"],
        ["superseded", "CONFIRM", "queued"],
        ["superseded", "FAIL", "queued"],
        ["superseded", "REJECT", "queued"],
        ["retrying", "FLUSH", "sending"],
        ["retrying", "EDIT", "queued"],
        ["retrying", "RETIRE", "retired"],
        ["deadLettered", "REVIVE", "queued"],
        ["deadLettered", "EDIT", "queued"],
        ["deadLettered", "RETIRE", "retired"],
    ],
});
