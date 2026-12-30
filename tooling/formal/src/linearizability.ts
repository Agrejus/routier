export type Operation<TInput, TOutput> = {
    readonly input: TInput;
    readonly output: TOutput;
    readonly invokedAt: number;
    readonly answeredAt: number;
};

export type Step<TState, TOutput> = {
    readonly state: TState;
    readonly output: TOutput;
};

export type SequentialModel<TState, TInput, TOutput> = {
    readonly initial: TState;
    readonly apply: (state: TState, input: TInput) => Step<TState, TOutput>;
    readonly matches: (expected: TOutput, actual: TOutput) => boolean;
    readonly fingerprint: (state: TState) => string;
};

export type Linearization<TInput, TOutput> =
    | { readonly kind: "linearizable"; readonly order: readonly Operation<TInput, TOutput>[] }
    | { readonly kind: "not-linearizable" };

type Entry<TInput, TOutput> = {
    readonly id: number;
    readonly operation: Operation<TInput, TOutput>;
};

const mayGoFirst = <TInput, TOutput>(remaining: readonly Entry<TInput, TOutput>[]): readonly Entry<TInput, TOutput>[] => {
    const deadline = Math.min(...remaining.map(entry => entry.operation.answeredAt));
    return remaining.filter(entry => entry.operation.invokedAt <= deadline);
};

export const linearize = <TState, TInput, TOutput>(
    history: readonly Operation<TInput, TOutput>[],
    model: SequentialModel<TState, TInput, TOutput>,
): Linearization<TInput, TOutput> => {
    const visited = new Set<string>();

    const search = (remaining: readonly Entry<TInput, TOutput>[], state: TState): readonly Entry<TInput, TOutput>[] | null => {
        if (remaining.length === 0) {
            return [];
        }
        const key = `${remaining.map(entry => entry.id).join(",")}|${model.fingerprint(state)}`;
        if (visited.has(key)) {
            return null;
        }
        visited.add(key);
        for (const entry of mayGoFirst(remaining)) {
            const step = model.apply(state, entry.operation.input);
            if (!model.matches(step.output, entry.operation.output)) {
                continue;
            }
            const rest = search(remaining.filter(other => other !== entry), step.state);
            if (rest !== null) {
                return [entry, ...rest];
            }
        }
        return null;
    };

    const order = search(history.map((operation, id) => ({ id, operation })), model.initial);
    if (order === null) {
        return { kind: "not-linearizable" };
    }
    return { kind: "linearizable", order: order.map(entry => entry.operation) };
};
