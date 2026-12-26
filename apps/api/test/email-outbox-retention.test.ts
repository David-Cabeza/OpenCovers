// ADR-0060, section 1: a mail that was given up stays for the team until its booking has ended and 24 hours have passed
// since. Then retention deletes it, in every venue. The rows are written by hand, because nothing writes one yet. The
// times are written with the database's clock, which is the one that judges them.
import { sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { runRetention } from "../src/lib/retention";
import { outbox } from "./email-outbox-rows";

const V = "eor-venue";
const OFF = "eor-off";

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE TABLE venues, idempotency_keys RESTART IDENTITY CASCADE`);
  await db.execute(sql`insert into venues (id, timezone, enabled) values (${V}, 'UTC', true), (${OFF}, 'UTC', false)`);
});

afterEach(() => {
  vi.useRealTimers();
});

/** A booking that ended `ended` ago (negative: it ends later) and its mail, given up `finished` ago or still waiting. */
async function mail(id: string, state: "pending" | "failed" | "uncertain", ended: string, finished: string | null, venueId = V) {
  await db.execute(sql`
    insert into reservations (id, venue_id, date, starts_at, ends_at, party_size, status)
    select ${id}, ${venueId}, (t - interval '2 hours')::date, t - interval '2 hours', t, 2, 'attended'
    from (select now() - ${ended}::interval as t) x`);
  await db.execute(sql`
    insert into email_outbox (reservation_id, recipient, venue_id, kind, version, state, mail_key, next_attempt_at, created_at, expires_at, finished_at)
    values (${id}, 'guest', ${venueId}, 'confirmation', 1, ${state}, gen_random_uuid(), now(), now() - interval '9 days', now() - interval '9 days', now() - ${finished}::interval)`);
}

it("deletes a mail given up once its booking has ended and 24 hours have passed, in every venue", async () => {
  await mail("a-failed", "failed", "1 minute", "24 hours 1 minute");
  await mail("b-uncertain", "uncertain", "30 days", "2 days");
  await mail("c-venue-off", "failed", "1 day", "2 days", OFF);
  await mail("d-too-recent", "failed", "30 days", "23 hours 59 minutes");
  await mail("e-not-ended", "uncertain", "-1 minute", "30 days");
  await mail("f-waiting", "pending", "8 days", null);

  await runRetention(db);

  expect(await outbox()).toEqual(["d-too-recent/guest", "e-not-ended/guest", "f-waiting/guest"]);
});

it.each([["ahead", 5], ["behind", -5]])("asks the database what time it is, so a server whose clock is %s decides nothing", async (_, days) => {
  await mail("a-too-recent", "failed", "1 day", "1 hour");
  await mail("b-not-ended", "failed", "-1 day", "2 days");
  await mail("c-due", "failed", "2 days", "2 days");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + days * 86_400_000);
  await runRetention(db);
  expect(await outbox()).toEqual(["a-too-recent/guest", "b-not-ended/guest"]);
});

it("works through more than one batch", async () => {
  for (const id of ["a", "b", "c", "d", "e"]) await mail(id, "failed", "3 days", "2 days");
  await runRetention(db, new Date(), { size: 2, perRun: 2 });
  expect(await outbox()).toHaveLength(1);
  await runRetention(db, new Date(), { size: 2, perRun: 2 });
  expect(await outbox()).toEqual([]);
});

it("does not wait for a mail that somebody is changing, and takes the rest", async () => {
  await mail("a-held", "failed", "3 days", "2 days");
  await mail("b-free", "failed", "3 days", "2 days");
  await db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from email_outbox where reservation_id = 'a-held' for update skip locked`);
    await runRetention(db);
  });
  expect(await outbox()).toEqual(["a-held/guest"]);
});
