import type { Chart } from "./chart";
import type { ChartPath } from "./paths";

type Step<TSubject> = (subject: TSubject) => Promise<void> | void;

export type ChartAdapter<TState extends string, TEvent extends string, TSubject> = {
    readonly start: () => Promise<TSubject> | TSubject;
    readonly stop: (subject: TSubject) => Promise<void> | void;
    readonly events: { readonly [E in TEvent]: Step<TSubject> };
    readonly states: { readonly [S in TState]: Step<TSubject> };
};

const located = async (where: string, step: () => Promise<void> | void): Promise<void> => {
    try {
        await step();
    } catch (error) {
        throw new Error(`${where}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
};

export const runPath = async <TState extends string, TEvent extends string, TSubject>(
    chart: Chart<TState, TEvent>,
    adapter: ChartAdapter<TState, TEvent, TSubject>,
    path: ChartPath<TState, TEvent>,
): Promise<void> => {
    const subject = await adapter.start();

    try {
        await located(`in ${chart.initial} at start`, () => adapter.states[chart.initial](subject));

        for (const [source, event, target] of path) {
            await located(`${event} from ${source}`, () => adapter.events[event](subject));
            await located(`in ${target} after ${source} -${event}->`, () => adapter.states[target](subject));
        }
    } finally {
        await adapter.stop(subject);
    }
};
