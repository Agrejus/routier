import { uuid } from '@routier/core/utilities';
import { describeChart } from '../../../tooling/formal/src/charts/describeChart';
import { pluginLifecycleAdapter } from '../../../tooling/formal/src/charts/pluginLifecycleAdapter';
import { pluginLifecycleChart } from '../../../tooling/formal/charts/pluginLifecycle';
import { MemoryPlugin } from './MemoryPlugin';

describeChart('MemoryPlugin', pluginLifecycleChart, pluginLifecycleAdapter(() => {
    const name = `lifecycle-${uuid(8)}`;
    return { open: () => new MemoryPlugin(name), remove: () => undefined };
}));
