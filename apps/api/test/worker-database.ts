// First setup file: points this worker's DATABASE_URL at its own database (test/databases.ts) before any test file or
// module reads it. Vitest numbers its workers from 1.
import { workerUrl } from "./databases.ts";

process.env.DATABASE_URL = workerUrl(process.env.VITEST_POOL_ID ?? 1);
