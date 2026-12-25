export class RowWriteOrder {
    private readonly tails = new Map<string, Promise<void>>();

    run<T>(keys: readonly string[], write: () => Promise<T>): Promise<T> {
        const earlier = keys.flatMap((key): Promise<void>[] => {
            const tail = this.tails.get(key);
            return tail == null ? [] : [tail];
        });
        const result = earlier.length === 0 ? write() : Promise.all(earlier).then(write);
        const tail = result.then((): void => undefined, (): void => undefined);

        for (const key of keys) {
            this.tails.set(key, tail);
        }

        void tail.then(() => this.release(keys, tail));
        return result;
    }

    private release(keys: readonly string[], tail: Promise<void>): void {
        for (const key of keys) {
            if (this.tails.get(key) === tail) {
                this.tails.delete(key);
            }
        }
    }
}
