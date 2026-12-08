import { and, count, eq, isNotNull, ne, or, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { guestAudit, guests, reservations, venues } from "../src/db/schema";
import { addToBlocklist, blocklistKeys } from "../src/lib/blocklist";
import { mergeGuest, unmergeGuest } from "../src/lib/guests";
import { runRetention } from "../src/lib/retention";
import { erase } from "../src/lib/venue";

// PostgreSQL takes at most 65,535 bind parameters in one statement. A venue admin decides how many guests are merged
// into one and how many reservations one guest holds, so no statement may bind one parameter per such row.
const N = 70_000;
const NOW = new Date("2026-11-13T12:00:00Z");
const LONG_AGO = "2020-01-01T00:00:00Z";

async function seedVenue(venueId: string) {
  await db.insert(venues).values({ id: venueId, timezone: "Europe/Madrid", retentionDays: 365 });
}

/** A root guest with `N` guests merged into it, written in one statement. */
async function seedFamily(venueId: string): Promise<string> {
  const root = `${venueId}-root`;
  await db.insert(guests).values({
    id: root,
    venueId,
    email: `${venueId}@example.com`,
    name: "Root",
    lastVisitAt: new Date(LONG_AGO),
  });
  await db.execute(sql`
    insert into guests (id, venue_id, email, name, merged_into, last_visit_at)
    select ${venueId} || '-m' || i, ${venueId}, ${venueId} || '-m' || i || '@example.com', 'Merged', ${root}, ${LONG_AGO}::timestamptz
    from generate_series(1, ${N}::int) as i`);
  return root;
}

async function liveGuests(venueId: string): Promise<number> {
  const [{ n }] = await db
    .select({ n: count() })
    .from(guests)
    .where(and(eq(guests.venueId, venueId), or(isNotNull(guests.email), isNotNull(guests.phone), ne(guests.name, ""))));
  return n;
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guest_blocklist, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
});

describe("statements over a tenant-sized set of rows", () => {
  it("retention clears a guest with more merged guests than a statement can bind", async () => {
    await seedVenue("bind-ret");
    await seedFamily("bind-ret");

    const result = await runRetention(db, NOW);

    expect(result.failures).toEqual([]);
    expect(await liveGuests("bind-ret")).toBe(0);
    const [{ n }] = await db
      .select({ n: count() })
      .from(guestAudit)
      .where(and(eq(guestAudit.venueId, "bind-ret"), eq(guestAudit.action, "expired")));
    expect(n).toBe(N + 1);
  }, 120_000);

  it("erasure removes a guest with more merged guests than a statement can bind", async () => {
    await seedVenue("bind-erase");
    const root = await seedFamily("bind-erase");

    const result = await erase(db, "bind-erase", root, undefined, "admin");

    expect(result.erasedGuests).toBe(N + 1);
    const [{ n }] = await db.select({ n: count() }).from(guests).where(eq(guests.venueId, "bind-erase"));
    expect(n).toBe(0);
  }, 120_000);

  it("blocking a guest with more merged guests than a statement can bind answers instead of failing", async () => {
    await seedVenue("bind-block");
    const root = await seedFamily("bind-block");

    const result = await addToBlocklist(db, blocklistKeys, "bind-block", "admin", { guestId: root }, null);

    // N + 1 contacts are more than a venue's list may hold.
    expect(result).toEqual({ ok: false, code: "blocklist_limit_reached" });
  }, 120_000);

  it("merges and unmerges a guest holding more reservations than a statement can bind", async () => {
    const venueId = "bind-merge";
    await seedVenue(venueId);
    await db.insert(guests).values([
      { id: "bind-merge-a", venueId, email: "a@example.com", name: "A", lastVisitAt: new Date(LONG_AGO) },
      { id: "bind-merge-b", venueId, email: "b@example.com", name: "B", lastVisitAt: new Date(LONG_AGO) },
    ]);
    await db.execute(sql`
      insert into reservations (id, venue_id, date, starts_at, ends_at, party_size, status, guest_id, guest_name)
      select 'bind-merge-r' || i, ${venueId}, '2020-01-01', ${LONG_AGO}::timestamptz, ${LONG_AGO}::timestamptz + interval '2 hours',
        2, 'completed', 'bind-merge-a', 'A'
      from generate_series(1, ${N}::int) as i`);

    expect(await mergeGuest(db, venueId, "bind-merge-a", "bind-merge-b", "bind-merge-key", "admin")).toEqual({
      ok: true,
      guestId: "bind-merge-b",
    });
    expect(await unmergeGuest(db, venueId, "bind-merge-a", "admin")).toEqual({ ok: true, guestId: "bind-merge-a" });
    const [{ n }] = await db
      .select({ n: count() })
      .from(reservations)
      .where(and(eq(reservations.venueId, venueId), eq(reservations.guestId, "bind-merge-a")));
    expect(n).toBe(N);
  }, 120_000);
});
