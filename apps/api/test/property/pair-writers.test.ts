// Property 7 (plan 4.5): no pair of writers deadlocks. For every pair of simultaneous writers (create, modify, a
// correction of the contact, cancel, status, table delete, guest merge and unmerge, venue configuration, erasure,
// retention sweep, waitlist seat and cancel, link reissue, a guest's self-service cancel) no Postgres error 40P01 and no
// 5xx reaches the client, and what is left satisfies the invariants sweep, with no booking on somebody else's record.
//
// The pair, its parameters, which writer starts first and the order the lock points are released in are drawn by
// fast-check. A lock point is either the first write of a writer to a table (a gate, pair-gates.ts) or a row lock held
// from outside (the way the lock-order suites stop a writer after the locks it took so far). The test holds some of them,
// so both writers stop where they stand; releasing them one at a time lets each want what the other holds, the shape of
// every deadlock the suite has pinned. A deadlock reaches the client as a 5xx or as venue_busy, and the check refuses both.
//
// Kills B063 (erasure locked against the other writers' order), B076 (merge locked guests before reservations), B091
// (retention and erasure locked a chain root before a merged guest) and B060 (retention locked guests then reservations,
// the reverse of erasure). The second describe replays one interleaving per bug, because the random search is a needle
// search at the few runs a pull request affords; the nightly job gives it PROPERTY_RUNS. Checked by reverting a fix: see
// the pull request.
//
// Pool: a request holds one connection for its whole transaction, the pair uses two and the polling one more; each held
// gate or row is a session of its own, at most 4. The pair never has more than 3 pool connections in play, under 6.
import fc from "fast-check";
import pg from "pg";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import app from "../../src/app";
import { db } from "../../src/db/client";
import { migrateDb } from "../../src/db/migrate";
import { guests, reservations, services, tables, venues } from "../../src/db/schema";
import { addKey } from "../../src/lib/api-keys";
import { mergeGuest } from "../../src/lib/guests";
import { WIDGET } from "../../src/lib/origin";
import { cancelReservation, createReservation, setStatus } from "../../src/lib/reservations";
import { runRetention } from "../../src/lib/retention";
import { mintLink } from "../../src/lib/self-service";
import { addDays, localDateTime } from "../../src/lib/time";
import { addWaitlist } from "../../src/lib/waitlist";
import { violations } from "../invariants";
import { ON_ANOTHERS_RECORD } from "./anothers-record";
import { check } from "./config";
import { GATES, dropGates, holdPoints, installGates, quiesce, type Point } from "./pair-gates";
import { lockOrderProblems } from "../lock-observer";

const CLEAR = sql`TRUNCATE TABLE sent_emails, waitlist, events, venue_sequences, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`;
const OWNER = "staff:owner";
const EVA = "eva@example.com";
const ANA = "ana@example.com";

beforeAll(async () => {
  await migrateDb();
  await db.execute(CLEAR);
  await installGates();
});
afterAll(async () => {
  await dropGates();
  await db.execute(CLEAR);
});

// ---- the world: one venue per run ---------------------------------------------------------------------------------

type World = {
  venue: string;
  key: string;
  date: string;
  eva: string;
  ana: string;
  res: Record<"r1" | "r2" | "r3" | "missed", string>;
  entry: string;
  linkId: string;
};

let runs = 0;
// Retention walks every venue while the other writer of a pair waits: with too many left in, it outlasts that wait.
const MOST_VENUES = 15;
// Nothing is emptied after a failure: a writer may still hold a transaction, the TRUNCATE would wait for it, and that
// error would be reported in place of the real one.
let failed = false;
beforeEach(({ onTestFailed }) =>
  onTestFailed(() => {
    failed = true;
  }),
);

/**
 * Eva booked table t1 (with a self-service link), Ana booked t2, Eva merged into Ana, Eva booked t3 after the merge, and
 * Eva waits on the waitlist: a merged chain, a link, a waitlist entry and three reservations for a writer to want. Ana
 * did not come for a fourth, at t4, which can be undone.
 */
async function seed(): Promise<World> {
  if (!failed && (await db.$count(venues)) >= MOST_VENUES) await db.execute(CLEAR);
  const n = ++runs;
  const venue = `prop-pair-${n}`;
  const key = `prop-pair-admin-${n}-${"x".repeat(32)}`;
  await db.insert(venues).values({ enabled: true, id: venue, timezone: "Europe/Madrid" });
  // Its own number, so that taking the emptying out or raising MOST_VENUES turns this red.
  if (!failed) expect(await db.$count(venues)).toBeLessThanOrEqual(15);
  await db.insert(services).values({ venueId: venue, name: "dinner", openStart: "18:00", openEnd: "23:59" });
  await db.insert(tables).values(["t1", "t2", "t3", "t4"].map((id) => ({ id, venueId: venue, name: id, seats: 4 })));
  await addKey(db, key, "prop-pair", [venue], "admin");
  // A day that is over, so that the writer that seats a booking is not refused as of a day to come (C159).
  const date = addDays(localDateTime(new Date(), "Europe/Madrid").date, -5);
  const book = async (contact: string, name: string, table: string, time: string) => {
    const made = await createReservation(
      db,
      venue,
      { date, time, durationMinutes: 60, partySize: 2, tableIds: [table], guestName: name, guestContact: contact, ownerPrincipal: OWNER },
      `${venue}-seed-${table}`,
    );
    if (!made.ok) throw new Error(`seed booking failed: ${made.code}`);
    return made.id;
  };
  const r1 = await book(EVA, "Eva", "t1", "19:00");
  const r2 = await book(ANA, "Ana", "t2", "19:00");
  const rows = await db.select().from(guests).where(eq(guests.venueId, venue));
  const eva = (rows.find((g) => g.email === EVA) as typeof guests.$inferSelect).id;
  const ana = (rows.find((g) => g.email === ANA) as typeof guests.$inferSelect).id;
  const merged = await mergeGuest(db, venue, eva, ana, `${venue}-seed-merge`, "seed");
  if (!merged.ok) throw new Error(`seed merge failed: ${merged.code}`);
  const r3 = await book(EVA, "Eva", "t3", "20:00");
  const missed = await book(ANA, "Ana", "t4", "19:00");
  const marked = await setStatus(db, venue, missed, "no_show", `${venue}-seed-missed`, null);
  if (!marked.ok) throw new Error(`seed no-show failed: ${marked.code}`);
  const link = await db.transaction((tx) => mintLink(tx, venue, r1, new Date(Date.now() + 86_400_000)));
  const added = await addWaitlist(db, venue, { partySize: 2, guestName: "Eva", guestContact: EVA });
  if (!added.ok) throw new Error("seed waitlist failed");
  return { venue, key, date, eva, ana, res: { r1, r2, r3, missed }, entry: added.id, linkId: link.token.split(".")[0] };
}

// ---- the writers ----------------------------------------------------------------------------------------------------

type Outcome = { status: number; code?: string; error?: string };

const reservationArb = fc.constantFrom("r1" as const, "r2" as const, "r3" as const);
const tableArb = fc.constantFrom("t1", "t2", "t3", "t4");
const contactArb = fc.constantFrom(EVA, ANA, "new@example.com");

type WriterSpec =
  | { kind: "create"; contact: string; table?: string; time: string }
  | { kind: "modify"; res: "r1" | "r2" | "r3"; change: "partySize" | "commentary" | "time" | "tables"; table: string }
  | { kind: "correct"; res: "r1" | "r2" | "r3"; contact: string }
  | { kind: "cancel"; res: "r1" | "r2" | "r3" }
  | { kind: "status"; res: "r1" | "r2" | "r3"; status: "seated" | "attended" | "no_show" }
  | { kind: "undo" }
  | { kind: "deleteTable"; table: string }
  | { kind: "merge"; direction: "evaIntoAna" | "anaIntoEva" }
  | { kind: "unmerge"; guest: "eva" | "ana" }
  | { kind: "config"; field: "retentionDays" | "maxActivePerGuestPerDay" | "overbookingCeiling" }
  | { kind: "erase"; target: "evaId" | "anaId" | "evaContact" | "anaContact" | "principal" }
  | { kind: "retention" }
  | { kind: "seatWaitlist" }
  | { kind: "cancelWaitlist" }
  | { kind: "reissueLink" }
  | { kind: "guestCancel" };

const KINDS = [
  "create", "modify", "correct", "cancel", "status", "undo", "deleteTable", "merge", "unmerge", "config", "erase", "retention", "seatWaitlist", "cancelWaitlist", "reissueLink", "guestCancel",
] as const;

const specOf = (kind: WriterSpec["kind"]): fc.Arbitrary<WriterSpec> => {
  switch (kind) {
    case "create":
      return fc.record({ kind: fc.constant("create" as const), contact: contactArb, table: fc.option(tableArb, { nil: undefined }), time: fc.constantFrom("19:00", "20:00", "21:30") });
    case "modify":
      return fc.record({ kind: fc.constant("modify" as const), res: reservationArb, change: fc.constantFrom("partySize", "commentary", "time", "tables"), table: tableArb });
    case "correct":
      return fc.record({ kind: fc.constant("correct" as const), res: reservationArb, contact: contactArb });
    case "cancel":
      return fc.record({ kind: fc.constant("cancel" as const), res: reservationArb });
    case "status":
      return fc.record({ kind: fc.constant("status" as const), res: reservationArb, status: fc.constantFrom("seated", "attended", "no_show") });
    case "deleteTable":
      return fc.record({ kind: fc.constant("deleteTable" as const), table: tableArb });
    case "merge":
      return fc.record({ kind: fc.constant("merge" as const), direction: fc.constantFrom("evaIntoAna", "anaIntoEva") });
    case "unmerge":
      return fc.record({ kind: fc.constant("unmerge" as const), guest: fc.constantFrom("eva", "ana") });
    case "config":
      return fc.record({ kind: fc.constant("config" as const), field: fc.constantFrom("retentionDays", "maxActivePerGuestPerDay", "overbookingCeiling") });
    case "erase":
      return fc.record({ kind: fc.constant("erase" as const), target: fc.constantFrom("evaId", "anaId", "evaContact", "anaContact", "principal") });
    default:
      return fc.constant({ kind } as WriterSpec);
  }
};

const anySpec = fc.constantFrom(...KINDS).chain(specOf);

/** Runs one writer through the API (or the library for the two that have no staff route) and reports what the client saw. */
async function run(w: World, spec: WriterSpec, slot: string): Promise<Outcome> {
  const idem = `${w.venue}-${slot}`;
  const call = async (method: string, path: string, body?: unknown, key: string | null = idem): Promise<Outcome> => {
    const res = await app.request(`/v1/venues/${w.venue}${path}`, {
      method,
      headers: { apikey: w.key, "content-type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let code: string | undefined;
    try {
      code = JSON.parse(text).code;
    } catch {}
    return { status: res.status, code, ...(res.status >= 500 ? { error: text.slice(0, 200) } : {}) };
  };
  try {
    switch (spec.kind) {
      case "create":
        return await call("POST", "/reservations", {
          date: w.date, time: spec.time, partySize: 2, guest: { name: "Guest", contact: spec.contact }, ...(spec.table ? { tables: [spec.table] } : {}),
        });
      case "modify": {
        const change =
          spec.change === "partySize" ? { partySize: 3 }
          : spec.change === "commentary" ? { commentary: "window seat" }
          : spec.change === "time" ? { time: "21:00" }
          : { tables: [spec.table] };
        return await call("POST", `/reservations/${w.res[spec.res]}/modify`, change);
      }
      case "correct":
        return await call("POST", `/reservations/${w.res[spec.res]}/modify`, { version: 1, guest: { name: "Corrected", contact: spec.contact } });
      case "cancel":
        return await call("POST", `/reservations/${w.res[spec.res]}/cancel`);
      case "status":
        return await call("POST", `/reservations/${w.res[spec.res]}/status`, { status: spec.status });
      case "undo":
        return await call("POST", `/reservations/${w.res.missed}/status/undo`, { version: 2 });
      case "deleteTable":
        return await call("DELETE", `/tables/${spec.table}`, undefined, null);
      case "merge": {
        const [from, into] = spec.direction === "evaIntoAna" ? [w.eva, w.ana] : [w.ana, w.eva];
        return await call("POST", `/guests/${from}/merge`, { intoGuestId: into });
      }
      case "unmerge":
        return await call("POST", `/guests/${spec.guest === "eva" ? w.eva : w.ana}/unmerge`, undefined, null);
      case "config": {
        const body =
          spec.field === "retentionDays" ? { retentionDays: 730 }
          : spec.field === "maxActivePerGuestPerDay" ? { maxActivePerGuestPerDay: 3 }
          : { overbookingCeiling: 1 };
        return await call("PUT", "/config", body, null);
      }
      case "erase": {
        const body =
          spec.target === "principal" ? { principal: OWNER }
          : { guestId: spec.target === "evaId" ? w.eva : spec.target === "anaId" ? w.ana : spec.target === "evaContact" ? EVA : ANA };
        return await call("POST", "/erasure", body, null);
      }
      case "seatWaitlist":
        return await call("POST", `/waitlist/${w.entry}/seat`, {});
      case "cancelWaitlist":
        return await call("POST", `/waitlist/${w.entry}/cancel`, {}, null);
      case "reissueLink":
        return await call("POST", `/reservations/${w.res.r1}/self-service-link`);
      case "retention": {
        const result = await runRetention(db, new Date(Date.now() + 10 * 365 * 86_400_000));
        return result.failures.length === 0
          ? { status: 200 }
          : { status: 500, error: `retention steps failed: ${JSON.stringify(result.failures)}` };
      }
      case "guestCancel": {
        const result = await cancelReservation(db, w.venue, w.res.r1, `${idem}-guest`, WIDGET, { linkId: w.linkId, cutoffMinutes: -100_000_000 });
        return result.ok ? { status: 200 } : { status: 409, code: result.code };
      }
    }
  } catch (err) {
    const cause = (err as { cause?: { code?: string } }).cause;
    return { status: 500, error: `${cause?.code ?? "no sqlstate"}: ${String(err).slice(0, 200)}` };
  }
}

// ---- one run ------------------------------------------------------------------------------------------------------

/** The lock points a schedule may hold, by name; `pointOf` resolves one against the run's world. */
const POINTS = [
  ...GATES.map((g) => `gate:${g}`),
  "guests:eva:for key share",
  "guests:ana:for key share",
  "guests:eva:for update",
  "guests:ana:for update",
  "reservations:r1:for key share",
  "reservations:r2:for key share",
  "reservations:r3:for key share",
  "waitlist:entry:for update",
];

function pointOf(w: World, label: string): Point {
  if (label.startsWith("gate:")) return { gate: label.slice(5) as (typeof GATES)[number] };
  const [table, who, mode] = label.split(":") as ["guests" | "reservations" | "waitlist", string, "for key share" | "for update"];
  const id = table === "guests" ? (who === "eva" ? w.eva : w.ana) : table === "waitlist" ? w.entry : w.res[who as "r1" | "r2" | "r3"];
  return { table, id, venue: w.venue, mode };
}

/** `points` are held from the start and released in this order; `bFirst` says which writer starts first. */
type Schedule = { a: WriterSpec; b: WriterSpec; bFirst: boolean; points: string[] };

const scheduleOf = (first: fc.Arbitrary<WriterSpec>): fc.Arbitrary<Schedule> =>
  fc.record({ a: first, b: anySpec, bFirst: fc.boolean(), points: fc.shuffledSubarray(POINTS, { maxLength: 4 }) });

const seen = new Set<string>();

/** Holds the gates, starts the writers one after the other, lets the gates go in turn and checks what came out. */
async function race(s: Schedule): Promise<true> {
  try {
    return await runPair(await seed(), s);
  } catch (err) {
    failed = true; // now, not when the test ends: fast-check goes on shrinking inside it
    throw err;
  }
}

async function runPair(w: World, s: Schedule): Promise<true> {
  const points = s.points.map((label) => pointOf(w, label));
  const hold = await holdPoints(points);
  const results: (Outcome | undefined)[] = [undefined, undefined];
  const started = new Set<number>();
  const running = () => [...started].filter((i) => results[i] === undefined).length;
  const start = (i: 0 | 1) => {
    started.add(i);
    return run(w, i === 0 ? s.a : s.b, i === 0 ? "a" : "b").then((r) => {
      results[i] = r;
      return r;
    });
  };
  const pending: Promise<Outcome>[] = [];
  try {
    const order: (0 | 1)[] = s.bFirst ? [1, 0] : [0, 1];
    for (const i of order) {
      pending.push(start(i));
      await quiesce(running);
    }
    for (const point of points) {
      await hold.release(point);
      await quiesce(running);
    }
  } finally {
    await hold.releaseAll();
  }
  const settled = await Promise.race([
    Promise.all(pending),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("a writer never settled")), 20_000)),
  ]);
  const report = JSON.stringify({ a: s.a, b: s.b, points: s.points, bFirst: s.bFirst, outcomes: settled });
  const bad = settled.filter((r) => r.status >= 500 || r.code === "venue_busy");
  if (bad.length) throw new Error(`a 5xx or venue_busy reached the client: ${report}`);
  const broken = await violations("pair-writers.test.ts", seen);
  if (broken.length) throw new Error(`state invariants broken: ${JSON.stringify(broken)} after ${report}`);
  const { rows: misplaced } = await db.execute(ON_ANOTHERS_RECORD);
  if (misplaced.length) throw new Error(`a booking is on somebody else's record: ${JSON.stringify(misplaced)} after ${report}`);
  // Read here, so a failure names the schedule. test/setup.ts fails the test otherwise.
  const disordered = process.env.LOCK_ORDER_REPORT ? [] : lockOrderProblems();
  if (disordered.length) throw new Error(`locks taken out of order: ${JSON.stringify(disordered)} after ${report}`);
  return true;
}

describe("property 7: no pair of writers deadlocks", () => {
  for (const kind of KINDS) {
    it(`${kind} against any writer`, async () => {
      await check(
        fc.asyncProperty(scheduleOf(specOf(kind)), (s) => race(s)),
        1,
      );
    }, 120_000);
  }
});

// The interleavings the suite pinned one by one after a deadlock, replayed through the same schedule: the random search
// above can reach them but does not have to. The first writer starts, runs into the held point, and the second starts.
describe("the pairs that deadlocked before", () => {
  const eva = { kind: "create", contact: EVA, table: "t4", time: "21:30" } as const;
  const pinned: [string, Schedule][] = [
    ["B091: retention walks a chain from its root while a booking for the merged guest locks it", { a: { kind: "retention" }, b: eva, bFirst: false, points: ["guests:eva:for key share"] }],
    ["B091: erasure of the chain root against a booking for the merged guest", { a: { kind: "erase", target: "anaId" }, b: eva, bFirst: false, points: ["guests:eva:for key share"] }],
    ["B091: erasure by principal against a booking for the merged guest", { a: { kind: "erase", target: "principal" }, b: eva, bFirst: false, points: ["guests:eva:for key share"] }],
    ["B060: retention against an erasure that waits on the waitlist entry", { a: { kind: "erase", target: "evaContact" }, b: { kind: "retention" }, bFirst: false, points: ["waitlist:entry:for update"] }],
    ["B063: erasure against a guest's cancel", { a: { kind: "erase", target: "evaId" }, b: { kind: "guestCancel" }, bFirst: false, points: ["gate:self_service_links"] }],
    ["B063: erasure against a link reissue", { a: { kind: "erase", target: "evaId" }, b: { kind: "reissueLink" }, bFirst: false, points: ["gate:self_service_links"] }],
    ["B063: erasure against a waitlist seat", { a: { kind: "erase", target: "evaContact" }, b: { kind: "seatWaitlist" }, bFirst: true, points: ["gate:waitlist"] }],
    ["B063: erasure against a modify", { a: { kind: "erase", target: "evaId" }, b: { kind: "modify", res: "r1", change: "partySize", table: "t1" }, bFirst: false, points: ["gate:reservations"] }],
    ["B076: a merge against an erasure of its target", { a: { kind: "merge", direction: "anaIntoEva" }, b: { kind: "erase", target: "evaId" }, bFirst: false, points: ["gate:guests"] }],
    ["B076: an unmerge against an erasure of the root", { a: { kind: "unmerge", guest: "eva" }, b: { kind: "erase", target: "anaId" }, bFirst: false, points: ["gate:reservations"] }],
  ];
  for (const [name, schedule] of pinned) {
    it(name, async () => {
      await race(schedule);
    }, 60_000);
  }
});

// The search can draw both modes of one guest row. Each is released on its own, and the row stays as locked as what is left.
describe("one row held in both modes", () => {
  it("stops whom the modes still held stop, in either release order", async () => {
    const w = await seed();
    const share = pointOf(w, "guests:eva:for key share");
    const update = pointOf(w, "guests:eva:for update");
    const probe = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await probe.connect();
    const free = (mode: "for key share" | "for update") =>
      probe.query(`select 1 from guests where venue_id = $1 and id = $2 ${mode} nowait`, [w.venue, w.eva]).then(
        () => true,
        (err: { code?: string }) => {
          if (err.code === "55P03") return false;
          throw err;
        },
      );
    try {
      for (const [first, second, shareFreeBetween] of [[update, share, true], [share, update, false]] as const) {
        const hold = await holdPoints([update, share]);
        try {
          expect(await free("for key share")).toBe(false);
          await hold.release(first);
          expect(await free("for key share")).toBe(shareFreeBetween);
          expect(await free("for update")).toBe(false);
          await hold.release(second);
          expect(await free("for update")).toBe(true);
        } finally {
          await hold.releaseAll();
        }
      }
    } finally {
      await probe.end();
    }
  });
});

// The random search meets this only if one guest cancels twice and a sweep comes before the venues are emptied.
describe("a guest with two cancelled bookings", () => {
  it("is erased by the retention sweep", async () => {
    const w = await seed();
    // r1 and r3 are both Eva's, who is merged into Ana.
    for (const res of ["r1", "r3"] as const) expect(await run(w, { kind: "cancel", res }, res)).toMatchObject({ status: 200 });
    expect(await run(w, { kind: "retention" }, "sweep")).toEqual({ status: 200 });
    const left = await db
      .select({ id: reservations.id })
      .from(reservations)
      .where(and(eq(reservations.venueId, w.venue), eq(reservations.erased, false)));
    expect(left).toEqual([]);
  });
});
