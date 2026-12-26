// An update shows the new version on its real addresses while the database refuses every write, and only then opens it
// (ADR-0059). So the API has to start and read on such a database, and take writes in the same process once it opens.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb, newestMigration } from "../src/db/migrate";
import { reservations, services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { waitUntil } from "./event-park";
import { startServer, type Server } from "./harness/server";

const apiDir = path.resolve(import.meta.dirname, "..");
const VENUE = "venue-read-only";
const KEY = "read-only-test-key";
const env = { PATH: process.env.PATH, DATABASE_URL: process.env.DATABASE_URL, RATE_LIMIT: "off" };
const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
let name: string;
let api: Server | undefined;

beforeAll(async () => {
  await migrateDb();
  await db.execute(sql`TRUNCATE TABLE venues, idempotency_keys, api_keys RESTART IDENTITY CASCADE`);
  await db.insert(venues).values({ id: VENUE, timezone: "Europe/Madrid", enabled: true });
  await db.insert(services).values({ venueId: VENUE, name: "dinner", openStart: "19:00", openEnd: "23:00" });
  await db.insert(tables).values([{ id: "1", venueId: VENUE, name: "T1", seats: 4 }]);
  await addKey(db, KEY, "read-only-test", [VENUE], "write");
  await admin.connect();
  name = (await admin.query("select current_database() as name")).rows[0].name;
});

afterAll(async () => {
  await api?.stop();
  await admin.query(`ALTER DATABASE "${name}" RESET default_transaction_read_only`);
  await admin.end();
});

const book = () =>
  fetch(`${api!.url}/v1/venues/${VENUE}/reservations`, {
    method: "POST",
    headers: { apikey: KEY, "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
    body: JSON.stringify({ date: "2030-05-10", time: "20:00", partySize: 2, guest: { name: "Read Only", contact: "guest@example.com" } }),
  });
const booked = () => db.select().from(reservations).where(eq(reservations.venueId, VENUE));

it("starts and answers on a database that refuses writes, accepts none, and takes them once it opens", { timeout: 60_000 }, async () => {
  await admin.query(`ALTER DATABASE "${name}" SET default_transaction_read_only = on`);
  const migrate = spawnSync(process.execPath, ["--import", "tsx", "src/db/run-migrate.ts"], { cwd: apiDir, env, encoding: "utf8" });
  expect(migrate.stderr).toBe("");
  expect(migrate.status).toBe(0);
  // instalar.sh takes the migration for done only with this last line, and with this number.
  expect(migrate.stdout.trimEnd().split("\n").at(-1)).toBe(`migrate: done, the database is at ${newestMigration()}`);
  api = await startServer(env, { preload: false });
  // The container stays healthy, and a monitor is told that nobody can book.
  expect((await fetch(`${api.url}/health`)).status).toBe(200);
  const ready = await fetch(`${api.url}/health/ready`);
  expect([ready.status, await ready.text()]).toEqual([503, '{"ok":false}']);
  expect((await book()).status).toBeGreaterThanOrEqual(500);
  expect(await booked()).toHaveLength(0);

  await admin.query(`ALTER DATABASE "${name}" RESET default_transaction_read_only`);
  await admin.query("select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()", [name]);
  await waitUntil(async () => (await fetch(`${api!.url}/health/ready`)).status === 200, "the API to reconnect", 10_000);
  expect((await book()).status).toBe(200);
  expect(await booked()).toHaveLength(1);
});

const tryBooking = (target: string) =>
  spawnSync(process.execPath, ["--import", "tsx", "src/db/try-booking.ts", target], { cwd: apiDir, env, encoding: "utf8" });

it("tries a booking on the copy it is told to, and on no other database", { timeout: 60_000 }, async () => {
  const before = await db.$count(reservations);
  for (const target of ["", "opencovers", "another_database"]) expect(tryBooking(target).status).toBe(2);
  expect(await db.$count(reservations)).toBe(before);
  const tried = tryBooking(name);
  expect(tried.status, tried.stderr).toBe(0);
  expect(tried.stdout).toContain("1 booking saved");
  expect(await db.$count(reservations)).toBe(before + 1);
});

it("says so when the version cannot save a booking", { timeout: 60_000 }, async () => {
  await admin.query("ALTER TABLE reservations ADD CONSTRAINT broken CHECK (guest_name <> 'Prueba') NOT VALID");
  try {
    const tried = tryBooking(name);
    expect(tried.status).toBe(1);
    expect(tried.stderr).toContain("try-booking failed: the API answered 500");
  } finally {
    await admin.query("ALTER TABLE reservations DROP CONSTRAINT broken");
  }
});
