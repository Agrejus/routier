import { area } from '../../stryker.base.mjs';

export default area([
    'plugins/encryption/src/**/*.ts',
], 90, {
    timeoutMS: 15_000,
    jest: {
        projectType: 'custom',
        configFile: 'tooling/stryker/jest.encryption.js',
        enableFindRelatedTests: true,
    },
});
