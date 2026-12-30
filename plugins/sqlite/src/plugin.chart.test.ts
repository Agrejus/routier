import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describeChart } from '../../../tooling/formal/src/charts/describeChart';
import { pluginLifecycleAdapter } from '../../../tooling/formal/src/charts/pluginLifecycleAdapter';
import { pluginLifecycleChart } from '../../../tooling/formal/charts/pluginLifecycle';
import { SqliteDbPlugin } from './index';

describeChart('SqliteDbPlugin on node:sqlite', pluginLifecycleChart, pluginLifecycleAdapter(() => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'routier-sqlite-lifecycle-chart-'));
    const file = path.join(directory, 'lifecycle.sqlite');
    return {
        open: () => new SqliteDbPlugin(file),
        remove: () => fs.rmSync(directory, { recursive: true, force: true }),
    };
}));
