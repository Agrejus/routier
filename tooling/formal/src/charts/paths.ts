import { getShortestPaths } from "xstate/graph";
import { eventsOf, machineOf, transitionKey, transitionsFrom, type Chart, type Transition } from "./chart";

export type ChartPath<TState extends string, TEvent extends string> = readonly Transition<TState, TEvent>[];

const stepsToTransitions = <TState extends string, TEvent extends string>(
    chart: Chart<TState, TEvent>,
    steps: readonly { readonly event: { readonly type: string }; readonly state: { readonly value: unknown } }[],
): ChartPath<TState, TEvent> => {
    const path: Transition<TState, TEvent>[] = [];
    let source = chart.initial;

    for (const step of steps) {
        const transition = transitionsFrom(chart, source).find(([, event, target]) => event === step.event.type && target === step.state.value);
        if (transition !== undefined) {
            path.push(transition);
            source = transition[2];
        }
    }

    return path;
};

export const shortestPathsTo = <TState extends string, TEvent extends string>(chart: Chart<TState, TEvent>): Map<TState, ChartPath<TState, TEvent>> => {
    const shortest = getShortestPaths(machineOf(chart), { events: eventsOf(chart).map(type => ({ type })) });
    const byState = new Map<TState, ChartPath<TState, TEvent>>();

    for (const statePath of shortest) {
        const state = chart.states.find(name => name === statePath.state.value);
        if (state !== undefined) {
            byState.set(state, stepsToTransitions(chart, statePath.steps));
        }
    }

    return byState;
};

const pathKey = (path: ChartPath<string, string>): string => path.map(transitionKey).join(" | ");

const isStrictPrefix = (shorter: ChartPath<string, string>, longer: ChartPath<string, string>): boolean =>
    shorter.length < longer.length && pathKey(longer).startsWith(`${pathKey(shorter)} | `);

export const chartPaths = <TState extends string, TEvent extends string>(chart: Chart<TState, TEvent>): ChartPath<TState, TEvent>[] => {
    const prefixes = shortestPathsTo(chart);
    const extended = chart.transitions.flatMap(first => {
        const prefix = prefixes.get(first[0]);
        if (prefix === undefined) {
            return [];
        }
        const pairs = transitionsFrom(chart, first[2]).map(second => [...prefix, first, second]);
        return [[...prefix, first], ...pairs];
    });

    return extended.filter((path, index) =>
        extended.findIndex(other => pathKey(other) === pathKey(path)) === index && !extended.some(other => isStrictPrefix(path, other)));
};

export const unreachableStates = <TState extends string, TEvent extends string>(chart: Chart<TState, TEvent>): TState[] => {
    const reachable = shortestPathsTo(chart);
    return chart.states.filter(state => !reachable.has(state));
};

export const uncoveredTransitions = <TState extends string, TEvent extends string>(
    chart: Chart<TState, TEvent>,
    paths: readonly ChartPath<TState, TEvent>[],
): string[] => {
    const covered = new Set(paths.flatMap(path => path.map(transitionKey)));
    return chart.transitions.map(transitionKey).filter(key => !covered.has(key));
};

export const describePath = (initial: string, path: ChartPath<string, string>): string =>
    path.reduce((text, [, event, target]) => `${text} -${event}-> ${target}`, initial);
