process.env.NODE_ENV = 'development';


const fc = require('fast-check');
fc.configureGlobal({ numRuns: Number(process.env.FC_NUM_RUNS ?? 100) });
