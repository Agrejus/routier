import { defineChart } from "../src/charts/chart";

export const pluginLifecycleChart = defineChart({
    id: "pluginLifecycle",
    title: "Plugin lifecycle",
    code: "core/src/plugins/types.ts",
    initial: "created",
    states: ["created", "ready", "busy", "destroyed"],
    transitions: [
        ["created", "WRITE", "ready"],
        ["created", "START_WRITE", "busy"],
        ["created", "DESTROY", "destroyed"],
        ["ready", "WRITE", "ready"],
        ["ready", "START_WRITE", "busy"],
        ["ready", "DESTROY", "destroyed"],
        ["busy", "SETTLE", "ready"],
        ["busy", "DESTROY", "destroyed"],
        ["destroyed", "WRITE", "ready"],
        ["destroyed", "DESTROY", "destroyed"],
    ],
});
