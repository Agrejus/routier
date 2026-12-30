import { createMachine } from "xstate";

export type Transition<TState extends string, TEvent extends string> = readonly [source: TState, event: TEvent, target: TState];

export type Chart<TState extends string, TEvent extends string> = {
    readonly id: string;
    readonly title: string;
    readonly code: string;
    readonly initial: TState;
    readonly states: readonly TState[];
    readonly transitions: readonly Transition<TState, TEvent>[];
};

export type AnyChart = Chart<string, string>;

export type StateOf<TChart> = TChart extends Chart<infer TState, string> ? TState : never;

export type EventOf<TChart> = TChart extends Chart<string, infer TEvent> ? TEvent : never;

export const defineChart = <const TState extends string, const TEvent extends string>(chart: {
    readonly id: string;
    readonly title: string;
    readonly code: string;
    readonly initial: NoInfer<TState>;
    readonly states: readonly TState[];
    readonly transitions: readonly (readonly [NoInfer<TState>, TEvent, NoInfer<TState>])[];
}): Chart<TState, TEvent> => chart;

export const eventsOf = <TState extends string, TEvent extends string>(chart: Chart<TState, TEvent>): TEvent[] =>
    [...new Set(chart.transitions.map(([, event]) => event))];

export const transitionsFrom = <TState extends string, TEvent extends string>(chart: Chart<TState, TEvent>, source: TState): Transition<TState, TEvent>[] =>
    chart.transitions.filter(([from]) => from === source);

export const transitionKey = ([source, event, target]: Transition<string, string>): string => `${source} -${event}-> ${target}`;

const duplicateTriggers = (chart: AnyChart): string[] => {
    const seen = new Set<string>();
    const duplicates: string[] = [];

    for (const [source, event] of chart.transitions) {
        const trigger = `${source} on ${event}`;
        if (seen.has(trigger)) {
            duplicates.push(`${chart.id}: ${trigger} has more than one target`);
        }
        seen.add(trigger);
    }

    return duplicates;
};

const unknownStates = (chart: AnyChart): string[] => {
    const known = new Set(chart.states);
    const named = [chart.initial, ...chart.transitions.flatMap(([source, , target]) => [source, target])];

    return [...new Set(named.filter(state => !known.has(state)))].map(state => `${chart.id}: ${state} is not a listed state`);
};

export const chartProblems = (chart: AnyChart): string[] => [...unknownStates(chart), ...duplicateTriggers(chart)];

export const machineOf = <TState extends string, TEvent extends string>(chart: Chart<TState, TEvent>) =>
    createMachine({
        id: chart.id,
        initial: chart.initial,
        states: Object.fromEntries(chart.states.map(state => [
            state,
            { on: Object.fromEntries(transitionsFrom(chart, state).map(([, event, target]) => [event, target])) },
        ])),
    });
