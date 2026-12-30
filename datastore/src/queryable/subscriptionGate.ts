export interface SubscriptionGate {
    whileOpen<T>(done: (result: T) => void): (result: T) => void;
    close(unsubscribe: () => void): () => void;
}

export const createSubscriptionGate = (): SubscriptionGate => {
    let open = true;

    return {
        whileOpen: <T>(done: (result: T) => void) => (result: T) => {
            if (open) {
                done(result);
            }
        },
        close: (unsubscribe: () => void) => () => {
            open = false;
            unsubscribe();
        }
    };
};
