// C79: two adds of one service, or of one table, that cross, so that each has looked for it and found nothing before
// either writes.
// `contract/add-only.test.ts` sends adds at once and leaves the crossing to chance; here a lock from outside holds both
// at their insert, which only the database can do.
import pg from "pg";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { waitUntil } from "./event-park";

const VENUE = "add-only-race";
const APIKEY = `key-${VENUE}`;

const post = (path: string, body: object) =>
  app.request(`/v1/venues/${VENUE}/${path}`, {
    method: "POST",
    headers: { apikey: APIKEY, "content-type": "application/json" },
    body: JSON.stringify({ ...body, createOnly: true }),
  });

const CASES = [
  {
    what: "service",
    table: "services" as const,
    sent: ["12:00", "13:00"],
    add: (openStart: string) => post("services", { name: "lunch", openStart, openEnd: "23:00" }),
    stored: async () => (await db.select().from(services).where(eq(services.venueId, VENUE))).map((s) => s.openStart),
  },
  {
    what: "table",
    table: "tables" as const,
    sent: ["Window", "Terrace"],
    add: (name: string) => post("tables", { id: "t1", name, seats: 4 }),
    stored: async () => (await db.select().from(tables).where(eq(tables.venueId, VENUE))).map((t) => t.name),
  },
];

/** Lets every session read the table and none write it, until `release`. */
async function holdWrites(table: "services" | "tables") {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query("begin");
  await client.query(`lock table ${table} in share mode`);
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

describe.each(CASES)("two adds of one $what that both found none", ({ table, sent, add, stored }) => {
  it("lets one in, refuses the other and keeps what the one that got in sent", async () => {
    const hold = await holdWrites(table);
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
    expect(await stored()).toEqual([sent[answers.findIndex((a) => a.status === 200)]]);
  });
});
