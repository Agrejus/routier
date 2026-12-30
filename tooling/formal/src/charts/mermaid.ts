import { transitionsFrom, type Chart } from "./chart";

const INDENT = "    ";

export const toMermaid = <TState extends string, TEvent extends string>(chart: Chart<TState, TEvent>): string => {
    const lines = [
        "stateDiagram-v2",
        `${INDENT}[*] --> ${chart.initial}`,
        ...chart.transitions.map(([source, event, target]) => `${INDENT}${source} --> ${target}: ${event}`),
        ...chart.states.filter(state => transitionsFrom(chart, state).length === 0).map(state => `${INDENT}${state} --> [*]`),
    ];

    return `${lines.join("\n")}\n`;
};

export const mermaidBlock = <TState extends string, TEvent extends string>(chart: Chart<TState, TEvent>): string =>
    `\`\`\`mermaid\n${toMermaid(chart)}\`\`\``;
