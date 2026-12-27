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

describe("ADR-0060 checks refuse a waiting mail that the engine must not write", () => {
  const mail = (over: { recipient?: string; kind?: string; state?: string; finished?: string | null; waits?: string } = {}) =>
    db.execute(sql`
      insert into email_outbox (reservation_id, recipient, venue_id, kind, version, state, mail_key, next_attempt_at, expires_at, finished_at)
      values (${`r-${n}`}, ${over.recipient ?? "guest"}, ${V}, ${over.kind ?? "confirmation"}, 1, ${over.state ?? "pending"},
        gen_random_uuid(), now(), now() + ${over.waits ?? "20 hours"}::interval, ${over.finished ?? null})`);

  beforeEach(() => reservation());

  it("accepts each kind for its recipient, in each state, for up to 20 hours", async () => {
    for (const [recipient, kind] of [["guest", "confirmation"], ["guest", "cancellation"], ["venue", "notice"], ["venue", "cancellation_notice"]]) {
      for (const state of ["pending", "failed", "uncertain"]) {
        await mail({ recipient, kind, state, finished: state === "pending" ? null : "2030-01-01T20:00:00Z" });
        await db.execute(sql`delete from email_outbox`);
      }
    }
  });

  it("the recipient and the state are known, and the kind is one of the recipient's", async () => {
    await refused(mail({ state: "sent", finished: "2030-01-01T20:00:00Z" }), "email_outbox_state");
    await refused(mail({ kind: "notice" }), "email_outbox_kind");
    await refused(mail({ recipient: "venue", kind: "cancellation" }), "email_outbox_kind");
    await expect(mail({ recipient: "staff" })).rejects.toMatchObject({ cause: { code: "23514" } });
  });

  it("only a mail that is not waiting has the time it stopped", async () => {
    await refused(mail({ finished: "2030-01-01T20:00:00Z" }), "email_outbox_finished");
    await refused(mail({ state: "failed" }), "email_outbox_finished");
  });

  it("no mail waits more than 20 hours", async () => {
    await refused(mail({ waits: "20 hours 1 second" }), "email_outbox_expires");
  });

  it("a booking owes one mail to each recipient", async () => {
    await mail();
    await mail({ recipient: "venue", kind: "notice" });
    await refused(mail({ kind: "cancellation" }), "email_outbox_reservation_id_recipient_pk");
  });
});
