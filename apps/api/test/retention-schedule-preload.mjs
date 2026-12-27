// Loaded by retention-schedule.test.ts into the API process: the wait before the first retention pass lasts 100 ms.
const real = globalThis.setTimeout;
const wait = Number(process.env.TEST_FIRST_RETENTION_MS);
globalThis.setTimeout = Object.assign((run, ms, ...args) => real(run, ms === wait ? 100 : ms, ...args), real);
