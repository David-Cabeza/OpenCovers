// ADR-0048: state that only code enforced before is refused by the database. Each test writes a violating row by
// SQL, skipping the API, and expects the named constraint to refuse it. A good row is written first so a refusal
// can only come from the value under test.
import { sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";

const V = "dbc-v";
let n = 0;

beforeAll(async () => {
  await migrateDb();
});

const wipe = () =>
  db.execute(
    sql`TRUNCATE TABLE venue_memberships, "user", waitlist, idempotency_keys, table_allocations, reservations, grants, api_keys, tables, venues RESTART IDENTITY CASCADE`,
  );

// The tests insert rows on purpose; leave none behind for the state sweep (invariants.ts).
afterEach(wipe);

beforeEach(async () => {
  await wipe();
  await db.execute(sql`insert into venues (id, timezone) values (${V}, 'UTC')`);
});

const reservation = (over: { status?: string; party?: number; ends?: string; late?: number | null } = {}) =>
  db.execute(sql`
    insert into reservations (id, venue_id, date, starts_at, ends_at, party_size, status, late_minutes, late_reported_at)
    values (${`r-${++n}`}, ${V}, '2030-01-01', '2030-01-01T20:00:00Z', ${over.ends ?? "2030-01-01T22:00:00Z"},
      ${over.party ?? 2}, ${over.status ?? "booked"}, ${over.late ?? null}, ${over.late == null ? null : sql`now()`})`);

const refused = (run: Promise<unknown>, constraint: string) =>
  expect(run).rejects.toMatchObject({ cause: { constraint } });

describe("ADR-0048 checks refuse a row written around the API", () => {
  it("accepts every value the engine writes", async () => {
    for (const status of ["booked", "seated", "attended", "no_show", "cancelled"]) await reservation({ status });
    await reservation({ late: 10 });
    await db.execute(sql`insert into tables (id, venue_id, seats) values ('t', ${V}, 1)`);
    await db.execute(sql`insert into waitlist (id, venue_id, party_size) values ('w1', ${V}, 1)`);
    await db.execute(sql`insert into waitlist (id, venue_id, party_size, status, reservation_id) values ('w2', ${V}, 2, 'seated', 'r')`);
    await db.execute(sql`insert into waitlist (id, venue_id, party_size, status) values ('w3', ${V}, 2, 'cancelled')`);
    await db.execute(sql`insert into api_keys (hash, principal, role) values ('k1', 'p', 'read'), ('k2', 'p', 'write'), ('k3', 'p', 'admin')`);
  });

  it("reservations.status is one of five", async () => {
    await refused(reservation({ status: "completed" }), "reservations_status");
    await reservation();
    await refused(db.execute(sql`update reservations set status = 'pending'`), "reservations_status");
  });

  it("reservations.party_size is at least 1", async () => {
    await refused(reservation({ party: 0 }), "reservations_party_size");
    await refused(reservation({ party: -3 }), "reservations_party_size");
  });

  it("reservations start before they end", async () => {
    await refused(reservation({ ends: "2030-01-01T20:00:00Z" }), "reservations_window");
    await refused(reservation({ ends: "2030-01-01T19:00:00Z" }), "reservations_window");
  });

  it("a late notice exists only on a booked reservation", async () => {
    await refused(reservation({ status: "seated", late: 10 }), "reservations_late_only_booked");
    await reservation({ late: 10 });
    await refused(db.execute(sql`update reservations set status = 'cancelled'`), "reservations_late_only_booked");
  });

  it("tables.seats is at least 1", async () => {
    await refused(db.execute(sql`insert into tables (id, venue_id, seats) values ('t', ${V}, 0)`), "tables_seats");
  });

  it("waitlist status, party size and seated reservation", async () => {
    await refused(db.execute(sql`insert into waitlist (id, venue_id, party_size, status) values ('w', ${V}, 2, 'expired')`), "waitlist_status");
    await refused(db.execute(sql`insert into waitlist (id, venue_id, party_size) values ('w', ${V}, 0)`), "waitlist_party_size");
    await refused(
      db.execute(sql`insert into waitlist (id, venue_id, party_size, status) values ('w', ${V}, 2, 'seated')`),
      "waitlist_seated_reservation",
    );
  });

  it("roles are read, write or admin, for keys and for memberships", async () => {
    await refused(db.execute(sql`insert into api_keys (hash, principal, role) values ('k', 'p', 'owner')`), "api_keys_role");
    await db.execute(
      sql`insert into "user" (id, name, email, email_verified, created_at, updated_at) values ('u', 'U', 'u@example.com', true, now(), now())`,
    );
    await refused(
      db.execute(sql`insert into venue_memberships (user_id, venue_id, role) values ('u', ${V}, 'owner')`),
      "venue_memberships_role",
    );
    await db.execute(sql`insert into venue_memberships (user_id, venue_id, role) values ('u', ${V}, 'admin')`);
  });
});
