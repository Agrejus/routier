import fc from "fast-check";

type ChunkRow = [number | null, string];

export type Delivery = {
    readonly chunks: readonly ChunkRow[][];
    readonly order: readonly number[];
};

export type ChunkOutcome = "resolved" | "pending" | "rejected";

const rowArbitrary: fc.Arbitrary<ChunkRow> = fc.tuple(fc.option(fc.integer(), { nil: null }), fc.string({ maxLength: 4 }));

const chunksArbitrary = fc.oneof(
    fc.constant<ChunkRow[][]>([[]]),
    fc.array(fc.array(rowArbitrary, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 5 }),
);

const indexes = (count: number): number[] => Array.from({ length: count }, (_, index) => index);

const swapped = (count: number) => fc.tuple(fc.nat(count - 1), fc.nat(count - 1)).map(([first, second]) => {
    const order = indexes(count);

    order[first] = second;
    order[second] = first;

    return order;
});

const duplicated = (count: number) => fc.tuple(fc.nat(count - 1), fc.nat(count)).map(([chunk, position]) => {
    const order = indexes(count);

    order.splice(Math.max(position, chunk + 1), 0, chunk);

    return order;
});

const dropped = (count: number) => fc.nat(count - 1).map(chunk => indexes(count).filter(index => index !== chunk));

const ordersFor = (count: number): fc.Arbitrary<number[]> => fc.oneof(
    fc.constant(indexes(count)),
    swapped(count),
    duplicated(count),
    dropped(count),
    fc.array(fc.nat(count - 1), { maxLength: count + 2 }),
);

export const deliveryArbitrary: fc.Arbitrary<Delivery> = chunksArbitrary.chain(chunks =>
    ordersFor(chunks.length).map(order => ({ chunks, order })));

export const expectedOutcome = (delivery: Delivery): ChunkOutcome => {
    const divergence = delivery.order.findIndex((chunk, position) => position < delivery.chunks.length && chunk !== position);

    if (divergence >= 0) {
        return "rejected";
    }

    return delivery.order.length >= delivery.chunks.length ? "resolved" : "pending";
};
