import { area, base } from '../../stryker.base.mjs';

export default area([
    'tooling/formal/src/**/*.ts',
    'tooling/formal/fuzz/**/*.ts',
    '!tooling/formal/src/charts/fixtures.ts',
    '!tooling/formal/fuzz/run.ts',
    '!tooling/formal/fuzz/seeds.ts',
], 90, {
    timeoutMS: 15_000,
    ignorePatterns: [
        ...base.ignorePatterns.filter(pattern => pattern !== 'docs'),
        '/docs/*',
        '!/docs/concepts',
        '/docs/concepts/*',
        '!/docs/concepts/lifecycle-charts.md',
    ],
    jest: {
        projectType: 'custom',
        configFile: 'tooling/stryker/jest.formal.js',
        enableFindRelatedTests: true,
    },
});
