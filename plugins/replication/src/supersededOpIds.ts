export const SUPERSEDED_OP_ID_LIMIT = 64;

const DELIMITER = '\u0000';

type SupersedingRow = { opId?: string; seq?: number; supersededOpIds?: string };

export const decodeOpIds = (encoded: string | undefined): string[] =>
    encoded == null ? [] : encoded.split(DELIMITER).filter(opId => opId !== '');

export const encodeOpIds = (opIds: readonly string[]): string | undefined =>
    opIds.length === 0 ? undefined : opIds.join(DELIMITER);

export const boundedOpIds = (opIds: readonly string[], own: string | undefined): string[] =>
    [...new Set(opIds)].filter(opId => opId !== '' && opId !== own).slice(0, SUPERSEDED_OP_ID_LIMIT);

export const inheritedOpIds = (replaced: SupersedingRow | undefined, own: string): string | undefined =>
    replaced == null ? undefined : encodeOpIds(boundedOpIds([replaced.opId ?? '', ...decodeOpIds(replaced.supersededOpIds)], own));

const newestFirst = (left: SupersedingRow, right: SupersedingRow): number =>
    (right.seq ?? Number.NEGATIVE_INFINITY) - (left.seq ?? Number.NEGATIVE_INFINITY);

export const supersededByWinner = (group: readonly SupersedingRow[], winner: SupersedingRow, retired: readonly SupersedingRow[]): string[] =>
    boundedOpIds(
        [...group, ...retired].sort(newestFirst).flatMap(row => [row === winner ? '' : row.opId ?? '', ...decodeOpIds(row.supersededOpIds)]),
        winner.opId
    );

export const supersededMeta = (opIds: readonly string[]): { supersededOpIds?: string[] } => {
    const unique = [...new Set(opIds)];

    return unique.length === 0 ? {} : { supersededOpIds: unique };
};
