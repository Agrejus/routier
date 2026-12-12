import type { Operation } from "./linearizability";

type Slot = { count: number };

export class HistoryRecorder<TInput, TOutput> {
    private clock = 0;
    private readonly operations: Operation<TInput, TOutput>[] = [];
    private readonly slots: Slot[] = [];

    invoke(input: TInput): (output: TOutput) => void {
        const invokedAt = this.clock++;
        const slot: Slot = { count: 0 };
        this.slots.push(slot);
        return output => {
            slot.count++;
            if (slot.count === 1) {
                this.operations.push({ input, output, invokedAt, answeredAt: this.clock++ });
            }
        };
    }

    get history(): readonly Operation<TInput, TOutput>[] {
        return this.operations;
    }

    get answerCounts(): readonly number[] {
        return this.slots.map(slot => slot.count);
    }
}
