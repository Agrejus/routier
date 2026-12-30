module.exports = require('../../jest.stryker')([
    '<rootDir>/plugins/sqlite/src/tests/wasmChannel.test.ts',
    '<rootDir>/plugins/sqlite/src/drivers/wasmChannel.test.ts',
    '<rootDir>/plugins/sqlite/src/drivers/wasmChannel.properties.test.ts',
    '<rootDir>/plugins/pglite/src/codedReadChannel.test.ts',
    '<rootDir>/plugins/pglite/src/codedReadChannel.properties.test.ts',
    '<rootDir>/plugins/pglite/src/codedReads.test.ts',
    '<rootDir>/plugins/pglite/src/codedReads.properties.test.ts',
]);
