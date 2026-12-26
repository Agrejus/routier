import { defineChart } from "../src/charts/chart";

export const subscriptionChart = defineChart({
    id: "subscription",
    title: "Live query subscription",
    code: "datastore/src/data-access/DataBridge.ts",
    initial: "idle",
    states: ["idle", "loading", "live", "recomputing", "abandoned", "disposed"],
    transitions: [
        ["idle", "SUBSCRIBE", "loading"],
        ["loading", "RESOLVE", "live"],
        ["loading", "DISPOSE", "abandoned"],
        ["live", "CHANGE", "recomputing"],
        ["live", "DISPOSE", "disposed"],
        ["recomputing", "RESOLVE", "live"],
        ["recomputing", "DISPOSE", "abandoned"],
        ["abandoned", "RESOLVE", "disposed"],
        ["disposed", "CHANGE", "disposed"],
    ],
});
