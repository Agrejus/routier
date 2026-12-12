import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describeChart } from '../../../tooling/formal/src/charts/describeChart';
import { pluginLifecycleAdapter } from '../../../tooling/formal/src/charts/pluginLifecycleAdapter';
import { pluginLifecycleChart } from '../../../tooling/formal/charts/pluginLifecycle';
import { FileSystemPlugin } from './FileSystemPlugin';

describeChart('FileSystemPlugin', pluginLifecycleChart, pluginLifecycleAdapter(() => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'routier-fs-lifecycle-chart-'));
    return {
        open: () => new FileSystemPlugin(directory, 'lifecycle'),
        remove: () => fs.rmSync(directory, { recursive: true, force: true }),
    };
}));
