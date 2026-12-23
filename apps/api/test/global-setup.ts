// Creates the base database if it is missing and one empty database per worker before the run, and drops the workers'
// after it. Each test file migrates its own database (migrateDb in its beforeAll), so nothing else is needed here.
import pg from "pg";
import { BASE_URL, databaseName, serial, workerCount, workerUrl } from "./databases.ts";

async function onServer<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
  const url = new URL(BASE_URL);
  url.pathname = "/postgres";
  const client = new pg.Client({ connectionString: url.href });
  try {
    await client.connect();
  } catch (cause) {
    throw new Error(`no test database server at ${url.host}; start it with: docker compose up -d db-test`, { cause });
  }
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

const runAll = (statements: string[]) =>
  onServer(async (client) => {
    for (const s of statements) await client.query(s);
  });

export default async function setup() {
  const base = databaseName(BASE_URL);
  await onServer(async (client) => {
    const found = await client.query("select 1 from pg_database where datname = $1", [base]);
    if (found.rowCount === 0) await client.query(`CREATE DATABASE "${base}"`);
  });
  if (serial()) return;
  const names = Array.from({ length: workerCount() }, (_, i) => `"${databaseName(workerUrl(i + 1))}"`);
  await runAll(names.flatMap((n) => [`DROP DATABASE IF EXISTS ${n} WITH (FORCE)`, `CREATE DATABASE ${n}`]));
  return () => runAll(names.map((n) => `DROP DATABASE IF EXISTS ${n} WITH (FORCE)`));
}
