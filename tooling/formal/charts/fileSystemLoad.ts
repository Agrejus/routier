import { defineChart } from "../src/charts/chart";

export const fileSystemLoadChart = defineChart({
    id: "fileSystemLoad",
    title: "File-system load",
    code: "plugins/file-system/src/FileSystemDbCollection.ts",
    initial: "unloaded",
    states: ["unloaded", "loading", "loaded", "destroyed", "empty"],
    transitions: [
        ["unloaded", "LOAD", "loading"],
        ["unloaded", "DESTROY", "destroyed"],
        ["loading", "LOAD", "loading"],
        ["loading", "READ_OK", "loaded"],
        ["loading", "READ_FAIL", "unloaded"],
        ["loading", "DESTROY", "destroyed"],
        ["loaded", "LOAD", "loaded"],
        ["loaded", "DESTROY", "destroyed"],
        ["destroyed", "LOAD", "empty"],
        ["empty", "LOAD", "empty"],
        ["empty", "DESTROY", "empty"],
    ],
});
