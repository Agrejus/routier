import { area } from '../../stryker.base.mjs';

export default area([
    'core/src/transfer/**/*.ts',
], 90, {
    timeoutMS: 15_000,
    jest: {
        projectType: 'custom',
        configFile: 'tooling/stryker/jest.transfer.js',
        enableFindRelatedTests: true,
    },
});
