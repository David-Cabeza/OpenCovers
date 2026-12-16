import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { user, venueMemberships, venues, webhookEndpoints } from "../src/db/schema";
import { transferCreator } from "../src/lib/signup";
import { createWebhook, MAX_WEBHOOKS_PER_VENUE } from "../src/lib/webhooks";

// Registering a webhook locks the venue row and then, through `created_by`, needs the creator's account row. Handing
// over the owner mark holds that account row and then writes the venue's audit log, which references the venue. A
// venue lock that stopped that reference check closed a cycle (Postgres aborts one side with 40P01). A lock held from
// outside stops each writer where the two cross.

const policy = { allowInsecure: false, resolveHost: async () => [{ address: "93.184.216.34", family: 4 as const }] };

const account = (id: string) => ({ id, name: id, email: `${id}@example.com`, emailVerified: false, createdAt: new Date(), updatedAt: new Date() });

const add = (venueId: string, createdBy: string | null) => createWebhook(db, venueId, "https://example.com/hook", policy, createdBy);

async function waiting(): Promise<number> {
  const r = await db.execute(
    sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
  );
  return Number((r.rows[0] as { n: number }).n);
}

/** Waits until `n` sessions wait for a lock. A writer that settled will not wait at all. */
async function blocked(n: number, writer: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (writer() || (await waiting()) >= n) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`never saw ${n} waiters`);
}

function start<T>(call: Promise<T>) {
  let done = false;
  const result = call.then(
    (value) => ({ value, error: "" }),
    (error: { cause?: { code?: string } }) => ({ value: undefined, error: error.cause?.code ?? String(error) }),
  );
  void result.then(() => (done = true));
  return { result, done: () => done };
}

/** Lets reads of `webhook_endpoints` through and stops inserts until the returned function runs. */
async function holdInserts() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query("begin");
  await client.query("lock table webhook_endpoints in share mode");
  return async () => {
    await client.query("rollback");
    await client.end();
  };
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(sql`TRUNCATE TABLE webhook_endpoints, idempotency_keys, "user", venues RESTART IDENTITY CASCADE`);
});

describe("webhook registration and the venue row lock", () => {
  it("settles a registration and the handover of the owner mark without a deadlock", async () => {
    const venueId = "hook-handover";
    await db.insert(venues).values({ id: venueId, timezone: "Europe/Madrid" });
    await db.insert(user).values([{ ...account("hook-owner"), firstSignup: true }, account("hook-heir")]);
    await db.insert(venueMemberships).values(["hook-owner", "hook-heir"].map((userId) => ({ userId, venueId, role: "admin" })));

    const release = await holdInserts();
    const adding = start(add(venueId, "hook-owner"));
    await blocked(1, adding.done);
    const handing = start(transferCreator(db, "hook-owner", "hook-heir"));
    await blocked(2, handing.done);
    await release();

    expect(await adding.result).toMatchObject({ error: "", value: { ok: true } });
    expect(await handing.result).toMatchObject({ error: "", value: { ok: true, changed: true } });
  });

  it("lets only one of two registrations take the last free place", async () => {
    const venueId = "hook-limit";
    await db.insert(venues).values({ id: venueId, timezone: "Europe/Madrid" });
    for (let i = 1; i < MAX_WEBHOOKS_PER_VENUE; i++) await add(venueId, null);

    const release = await holdInserts();
    const first = start(add(venueId, null));
    await blocked(1, first.done);
    const second = start(add(venueId, null));
    await blocked(2, second.done);
    await release();

    expect(await first.result).toMatchObject({ error: "", value: { ok: true } });
    expect(await second.result).toMatchObject({ error: "", value: { ok: false, code: "webhook_limit_reached" } });
    expect(await db.select().from(webhookEndpoints).where(eq(webhookEndpoints.venueId, venueId))).toHaveLength(MAX_WEBHOOKS_PER_VENUE);
  });
});
