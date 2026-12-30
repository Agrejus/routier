import { describe, it } from "@jest/globals";
import type { Chart } from "./chart";
import { chartPaths, describePath } from "./paths";
import { runPath, type ChartAdapter } from "./runPath";

export type KnownDefects = { readonly [pathFragment: string]: string };

const defectOf = (pathName: string, defects: KnownDefects): string | undefined =>
    Object.entries(defects).find(([fragment]) => pathName.includes(fragment))?.[1];

export const describeChart = <TState extends string, TEvent extends string, TSubject>(
    name: string,
    chart: Chart<TState, TEvent>,
    adapter: ChartAdapter<TState, TEvent, TSubject>,
    defects: KnownDefects = {},
): void => {
    const paths = chartPaths(chart).map(path => ({ path, pathName: describePath(chart.initial, path) }));
    const unmatched = Object.keys(defects).filter(fragment => !paths.some(({ pathName }) => pathName.includes(fragment)));

    if (unmatched.length > 0) {
        throw new Error(`${chart.id}: known defects name steps no generated path takes: ${unmatched.join(", ")}`);
    }

    describe(`${chart.title} chart: ${name}`, () => {
        for (const { path, pathName } of paths) {
            const defect = defectOf(pathName, defects);
            if (defect === undefined) {
                it(pathName, () => runPath(chart, adapter, path));
            } else {
                it.failing(`${pathName} (known defect ${defect})`, () => runPath(chart, adapter, path));
            }
        }
    });
};
