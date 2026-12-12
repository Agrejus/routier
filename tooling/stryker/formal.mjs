import { area } from '../../stryker.base.mjs';

export default area([
    'tooling/formal/src/**/*.ts',
    'tooling/formal/fuzz/**/*.ts',
], 90, {
    timeoutMS: 15_000,
    jest: {
        projectType: 'custom',
        configFile: 'tooling/stryker/jest.formal.js',
        enableFindRelatedTests: true,
    },
});
