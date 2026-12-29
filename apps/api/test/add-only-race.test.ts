// C79: two adds of one service that cross, so that each has looked for the name and found nothing before either writes.
// `contract/add-only.test.ts` sends adds at once and leaves the crossing to chance; here a lock from outside holds both
// at their insert, which only the database can do.
import pg from "pg";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { services, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { waitUntil } from "./event-park";

const VENUE = "add-only-race";
const APIKEY = `key-${VENUE}`;

const add = (openStart: string) =>
  app.request(`/v1/venues/${VENUE}/services`, {
    method: "POST",
    headers: { apikey: APIKEY, "content-type": "application/json" },
    body: JSON.stringify({ name: "lunch", openStart, openEnd: "23:00", createOnly: true }),
  });

/** Lets every session read `services` and none write it, until `release`. */
async function holdServiceWrites() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query("begin");
  await client.query("lock table services in share mode");
  return {
    release: async () => {
      await client.query("commit");
      await client.end();
    },
  };
}

async function lockWaiters(): Promise<number> {
  const { rows } = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
  );
  return rows[0].n;
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
  await db.insert(venues).values({ id: VENUE, timezone: "Europe/Madrid" });
  await addKey(db, APIKEY, `p-${VENUE}`, [VENUE], "admin");
});

describe("two adds of one service that both found no service of that name", () => {
  it("lets one in, refuses the other and keeps what the one that got in sent", async () => {
    const sent = ["12:00", "13:00"];
    const hold = await holdServiceWrites();
    const calls = sent.map(add);
    try {
      await waitUntil(async () => (await lockWaiters()) === sent.length, "both adds to wait at their insert");
    } finally {
      await hold.release();
    }
    const answers = await Promise.all(
      (await Promise.all(calls)).map(async (res) => ({ status: res.status, code: ((await res.json()) as { code?: string }).code })),
    );

    expect(answers.map((a) => `${a.status} ${a.code ?? ""}`).sort()).toEqual(["200 ", "409 already_exists"]);
    const stored = await db.select().from(services).where(eq(services.venueId, VENUE));
    expect(stored.map((s) => s.openStart)).toEqual([sent[answers.findIndex((a) => a.status === 200)]]);
  });
});
