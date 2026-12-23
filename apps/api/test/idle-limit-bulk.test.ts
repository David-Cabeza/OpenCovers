// Sealing and opening blocked data is CPU work inside a transaction, which PostgreSQL counts as idle (ADR-0056). Neither
// may depend on how many rows there are. The idle limit is set short here, before the pool is created.
import { createPrivateKey } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_IDLE_TRANSACTION_TIMEOUT_MS = "1000";
});

import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { guests, venues } from "../src/db/schema";
import { exportBlocked } from "../src/lib/blocked-export";
import { DEV_PRIVATE_KEY } from "../src/lib/blocking";
import { erase } from "../src/lib/venue";

// Enough that sealing them all, or opening them all, takes well over the limit.
const N = 20_000;
const VENUE = "idle-bulk";

beforeAll(async () => {
  await migrateDb();
  await db.execute(sql`TRUNCATE TABLE blocked_data_access, blocked_data, guest_audit, guests, venues CASCADE`);
  await db.insert(venues).values({ id: VENUE, timezone: "Europe/Madrid" });
  await db.insert(guests).values({ id: "root", venueId: VENUE, email: "root@example.com", name: "Root", lastVisitAt: new Date() });
  await db.execute(sql`
    insert into guests (id, venue_id, email, name, merged_into, last_visit_at)
    select 'm' || i, ${VENUE}, 'm' || i || '@example.com', 'Merged', 'root', now()
    from generate_series(1, ${N}::int) as i`);
});
afterAll(() => {
  delete process.env.DATABASE_IDLE_TRANSACTION_TIMEOUT_MS;
});

describe("blocked data in bulk, with a short idle limit", () => {
  it("is sealed by an erasure that takes longer than the limit", async () => {
    expect(await erase(db, VENUE, "root", undefined, "admin")).toMatchObject({ erasedGuests: N + 1 });
  }, 120_000);

  it("is opened by an export that takes longer than the limit", async () => {
    const privateKey = createPrivateKey({ key: Buffer.from(DEV_PRIVATE_KEY, "base64"), format: "der", type: "pkcs8" });

    const result = await exportBlocked(db, { privateKey, venueId: VENUE, reason: "test", subjectId: null });

    expect(result.ok && result.rows.length).toBe(N + 1);
  }, 120_000);
});
