import { area } from '../../stryker.base.mjs';

export default area([
    'plugins/file-system/src/**/*.ts',
], 90, {
    timeoutMS: 15_000,
    jest: {
        projectType: 'custom',
        configFile: 'tooling/stryker/jest.fileSystem.js',
        enableFindRelatedTests: true,
    },
});
