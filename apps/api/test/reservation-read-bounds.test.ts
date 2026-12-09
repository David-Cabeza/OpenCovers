import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { MAX_RESERVATIONS_PER_READ, MAX_SEARCH_DAYS } from "../src/lib/reservations";

// C101: a range search covers at most 93 days and answers at most 10,000 reservations, and the principal list is cut
// at 10,000 (security audit run 2, the deferred reservation-read unit).

function get(path: string, key = "read-bounds") {
  return app.request(`/v1/venues/bounds${path}`, { headers: { apikey: key } });
}

async function seed(count: number, principal: string) {
  await db.execute(sql`insert into reservations (id, venue_id, date, service, zone, starts_at, ends_at, party_size, status, booked_via, basis, owner_principal, guest_name, guest_contact)
    select ${principal}||g, 'bounds', date '2026-01-01', 'dinner', 'Room', timestamptz '2026-01-01 21:00+00' + g * interval '1 second', timestamptz '2026-01-01 22:00+00' + g * interval '1 second', 2, 'attended', 'staff', 'x', ${principal}, 'Guest', 'mail@example.com'
    from generate_series(1, ${count}) g`);
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
  await db.insert(venues).values({ enabled: true, id: "bounds", timezone: "Europe/Madrid" });
  await addKey(db, "read-bounds", "reader", ["bounds"], "read");
  await seed(25, "few");
});

describe("reservation read bounds", () => {
  it("keeps a search of the longest range whole", async () => {
    const res = await get("/reservations/search?dateStart=2026-01-01&dateEnd=2026-04-04");
    expect(MAX_SEARCH_DAYS).toBe(93);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { reservations: unknown[] }).reservations).toHaveLength(25);
  });

  it("refuses a longer range, by dates or by nights", async () => {
    for (const query of [
      "dateStart=2026-01-01&dateEnd=2026-04-05",
      "dateStart=2000-01-01&dateEnd=2100-01-01",
      "nightStart=2026-01-01&nightEnd=2026-04-05",
    ]) {
      const res = await get(`/reservations/search?${query}`);
      expect(res.status, query).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe("invalid_request");
    }
  });

  it("refuses a date that is not a date", async () => {
    const res = await get("/reservations/search?dateStart=soon&dateEnd=2026-02-01");
    expect(res.status).toBe(400);
  });

  it("refuses a range that holds more than the cap and cuts the principal list", async () => {
    await seed(MAX_RESERVATIONS_PER_READ + 1, "many");
    const search = await get("/reservations/search?dateStart=2026-01-01&dateEnd=2026-01-02");
    expect(search.status).toBe(400);
    const narrow = await get("/reservations/search?dateStart=2026-01-01&dateEnd=2026-01-02&status=booked");
    expect(narrow.status).toBe(200);
    await addKey(db, "many-bounds", "many", ["bounds"], "read");
    const list = await get("/reservations", "many-bounds");
    expect(list.status).toBe(200);
    expect(((await list.json()) as { reservations: unknown[] }).reservations).toHaveLength(MAX_RESERVATIONS_PER_READ);
  }, 120_000);
});
