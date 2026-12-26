import { area } from '../../stryker.base.mjs';

export default area([
    'plugins/sqlite/src/drivers/wasmChannel.ts',
    'plugins/pglite/src/codedReadChannel.ts',
    'plugins/pglite/src/codedReads.ts',
], 90, {
    timeoutMS: 15_000,
    jest: {
        projectType: 'custom',
        configFile: 'tooling/stryker/jest.workerChannels.js',
        enableFindRelatedTests: false,
    },
});
