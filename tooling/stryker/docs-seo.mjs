import { area, base } from '../../stryker.base.mjs';

export default area([
    'docs/.vitepress/seo.ts',
    'docs/.vitepress/seo-api-reference.ts',
    'docs/.vitepress/seo-summary.ts',
], 100, {
    ignorePatterns: [
        ...base.ignorePatterns.filter((pattern) => pattern !== 'docs'),
        'docs/node_modules',
        'docs/public',
        'docs/.vitepress/dist',
        'docs/.vitepress/cache',
    ],
    reporters: ['html', 'clear-text', 'progress', 'json'],
    jest: {
        projectType: 'custom',
        configFile: 'tooling/stryker/jest.docs-seo.js',
        enableFindRelatedTests: true,
    },
});
