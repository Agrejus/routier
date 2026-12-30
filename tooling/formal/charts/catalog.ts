import type { AnyChart } from "../src/charts/chart";
import { entityChangeTrackingChart } from "./entityChangeTracking";
import { fileSystemLoadChart } from "./fileSystemLoad";
import { keptConnectionChart } from "./keptConnection";
import { pluginLifecycleChart } from "./pluginLifecycle";
import { queuedChangeChart } from "./queuedChange";
import { subscriptionChart } from "./subscription";

export const chartCatalog: readonly AnyChart[] = [
    queuedChangeChart,
    pluginLifecycleChart,
    entityChangeTrackingChart,
    subscriptionChart,
    keptConnectionChart,
    fileSystemLoadChart,
];
