// Creates one empty database per worker before the run and drops them after it. Each test file migrates its own
// database (migrateDb in its beforeAll), so nothing else is needed here.
import pg from "pg";
import { BASE_URL, databaseName, serial, workerCount, workerUrl } from "./databases.ts";

async function onServer(statements: string[]) {
  const client = new pg.Client({ connectionString: BASE_URL });
  await client.connect();
  try {
    for (const s of statements) await client.query(s);
  } finally {
    await client.end();
  }
}

export default async function setup() {
  if (serial()) return;
  const names = Array.from({ length: workerCount() }, (_, i) => `"${databaseName(workerUrl(i + 1))}"`);
  await onServer(names.flatMap((n) => [`DROP DATABASE IF EXISTS ${n} WITH (FORCE)`, `CREATE DATABASE ${n}`]));
  return () => onServer(names.map((n) => `DROP DATABASE IF EXISTS ${n} WITH (FORCE)`));
}
