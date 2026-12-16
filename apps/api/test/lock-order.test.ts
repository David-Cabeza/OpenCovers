// The lock-order check itself: each rule fires on a real transaction that breaks it, and stays quiet on one that does
// not. Every case drains the problems it makes, so that test/setup.ts does not fail on them.
import { sql, type SQL } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { guests, reservations, venues } from "../src/db/schema";
import { lockOrderProblems } from "./lock-observer";
import { judge, type Lock } from "./lock-order";

const advisory = (name: string, mode: "" | "_shared" = "") => sql`select pg_advisory_xact_lock${sql.raw(mode)}(hashtextextended(${`${name}:lo`}, 0))`;
const reservation = (clause: string) => sql`select 1 from reservations where id = 'lo-res' ${sql.raw(clause)}`;
const guest = (clause: string) => sql`select 1 from guests where id = 'lo-guest' ${sql.raw(clause)}`;
const venue = (clause: string) => sql`select 1 from venues where id = 'lo' ${sql.raw(clause)}`;

async function problemsOf(...statements: SQL[]): Promise<string[]> {
  lockOrderProblems();
  await db.transaction(async (tx) => {
    for (const statement of statements) await tx.execute(statement);
  });
  // The part before the caller: the rule and the two locks.
  return lockOrderProblems().map((problem) => problem.split(" | ")[0]!);
}

beforeAll(async () => {
  await migrateDb();
  await db.insert(venues).values({ id: "lo", timezone: "Europe/Madrid" }).onConflictDoNothing();
  await db.insert(guests).values({ id: "lo-guest", venueId: "lo", name: "G", email: "lo@example.com", lastVisitAt: new Date() }).onConflictDoNothing();
  const at = new Date("2030-01-01T19:00:00Z");
  await db
    .insert(reservations)
    .values({ id: "lo-res", venueId: "lo", date: "2030-01-01", status: "booked", startsAt: at, endsAt: new Date(at.getTime() + 3_600_000), partySize: 2, guestName: "G", guestContact: "" })
    .onConflictDoNothing();
});

describe.skipIf(process.env.LOCK_ORDER === "off")("the lock-order check", () => {
  it("accepts the order, a lock taken again and several locks of one class", async () => {
    expect(
      await problemsOf(advisory("idempotency"), advisory("guest-night"), advisory("guest-night:other"), advisory("planner"), advisory("idempotency"), advisory("events")),
    ).toEqual([]);
  });

  it("reports two advisory locks taken the wrong way round", async () => {
    expect(await problemsOf(advisory("overbooking"), advisory("planner"))).toEqual(["out of order: advisory:planner [exclusive] while holding advisory:overbooking [exclusive]"]);
  });

  it("reports two row locks taken the wrong way round", async () => {
    expect(await problemsOf(guest("for update"), reservation("for no key update"))).toEqual([
      "out of order: row:reservations [no key update] while holding row:guests [update]",
    ]);
  });

  it("sees the lock of an UPDATE, not only of a FOR clause", async () => {
    expect(await problemsOf(advisory("events"), sql`update reservations set party_size = 2 where id = 'lo-res'`)).toEqual([
      "out of order: row:reservations [no key update] while holding advisory:events [exclusive]",
    ]);
  });

  it("does not order a statement that does not wait", async () => {
    expect(await problemsOf(guest("for update"), reservation("for update skip locked"))).toEqual([]);
  });

  it("reports a lock made stronger", async () => {
    expect(await problemsOf(guest("for share"), guest("for update"))).toEqual(["upgrade: row:guests [update] while holding row:guests [share]"]);
    expect(await problemsOf(advisory("accepting", "_shared"), advisory("accepting"))).toEqual([
      "upgrade: advisory:accepting [exclusive] while holding advisory:accepting [shared]",
    ]);
  });

  it("reports anything taken under a venue row held FOR UPDATE", async () => {
    expect(await problemsOf(venue("for update"), advisory("planner"))).toEqual([
      "after parent for update: advisory:planner [exclusive] while holding row:venues [update]",
    ]);
  });

  it("does not order the key share a foreign key takes on the venue", async () => {
    expect(await problemsOf(advisory("planner"), venue("for key share"), advisory("overbooking"))).toEqual([]);
  });

  it("wants an account's foreign-key check before the audit log its FOR UPDATE holder goes on to take", () => {
    const counter: Lock = { cls: "row:venue_sequences", id: "lo/audit", mode: "no key update" };
    const check: Lock = { cls: "row:user", id: "u", mode: "key share" };
    expect(judge([check], [counter], false)).toEqual([]);
    expect(judge([counter], [check], false)).toEqual([{ rule: "out of order", acquired: check, held: counter }]);
    const owner: Lock = { ...check, mode: "update" };
    expect(judge([owner], [counter], false)).toEqual([]);
  });

  it("wants a guarded row's parent row locked, not only referenced", () => {
    const link: Lock = { cls: "row:self_service_links", id: "l", mode: "no key update" };
    const parent: Lock = { cls: "row:reservations", id: "r", mode: "update" };
    expect(judge([parent], [link], false)).toEqual([]);
    expect(judge([{ ...parent, mode: "key share" }], [link], false)).toEqual([{ rule: "unguarded", acquired: link }]);
  });

  it("reports a lock class the order does not name", async () => {
    expect(await problemsOf(advisory("brand-new"))).toEqual(["unknown lock: advisory:brand-new [exclusive]"]);
  });
});
