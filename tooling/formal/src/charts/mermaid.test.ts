import { describe, expect, it } from "@jest/globals";
import { mermaidBlock, toMermaid } from "./mermaid";
import { doorChart } from "./fixtures";

const doorDiagram = [
    "stateDiagram-v2",
    "    [*] --> closed",
    "    closed --> open: OPEN",
    "    open --> closed: CLOSE",
    "    closed --> locked: LOCK",
    "    locked --> closed: UNLOCK",
    "    locked --> broken: KICK",
    "    open --> open: OPEN",
    "    broken --> [*]",
    "",
].join("\n");

describe("toMermaid", () => {
    it("draws the start, every transition and every final state", () => {
        expect(toMermaid(doorChart)).toBe(doorDiagram);
    });
});

describe("mermaidBlock", () => {
    it("fences the diagram as a mermaid code block", () => {
        expect(mermaidBlock(doorChart)).toBe(`\`\`\`mermaid\n${doorDiagram}\`\`\``);
    });
});
