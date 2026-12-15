// Property 8 (plan 4.5, group E): after any history of bookings, guest merges, erasures and retention, a value that
// was erased is in no text column of the database outside the blocked store (ADR-0045: erasure returns counts, keeps
// hashes and seals the erased values in `blocked_data`, which only an operator command reads).
//
// Reverting the fix of B242 (erasing a merged guest left its contact on bookings made after the merge) turns it red: see
// the PR. It also covers the rule B033 broke (an erased booking revived or re-identified by a later merge or modify).
// B229 and B046 (retention that failed on a large venue, or deleted a whole batch) depend on size (65,535 bind
// parameters, a batch of rows), which a property this small does not reach; their tests stay in bind-limit.test.ts and
// blocklist.test.ts. What this property keeps is the rule they broke: after retention the values are blanked. B031 and
// B032 (a limit on emails, a bound on public dates) have no erased value to look for and are not covered.
//
// The search. Every value of the history is invented and carries a sentinel made of this run's random tag, the
// iteration and a counter. Tables and columns come from information_schema (every text, varchar, json, jsonb and array
// column of every table of the public schema), so a table added tomorrow is searched without a change here. A table
// may hold an erased value only if it is the blocked store, and the test says so through EXPORT_PLAN (lib/export.ts):
// a table that plan does not know fails the run, so a new table has to be classified first. The delivery payloads a
// webhook receives and the event feed are searched too.
//
// The model. Each person has one contact. A booking carries a name, and maybe a note and a dietary note, each a token
// of its own. Erasing a person erases that person's bookings and waitlist entries and those of everyone merged into
// them; the model reads who is merged into whom from the database after each merge, since that is not what is under
// test. Retention is judged by the database: a booking whose `erased` flag is set must hold none of its tokens. A
// contact must be gone once nobody holds a live booking or waitlist entry under it. A note or dietary note that a
// modify replaced must be gone too (ADR-0045, decision 6: the old value is sealed, not kept).
//
// Rows are written through the engine's own functions and truncated before and after, so the suite's sweep finds none.
import { randomBytes } from "node:crypto";
import fc from "fast-check";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../src/db/client";
import { migrateDb } from "../../src/db/migrate";
import { services, tables, venues } from "../../src/db/schema";
import { EXPORT_PLAN } from "../../src/lib/export";
import { mergeGuest, unmergeGuest } from "../../src/lib/guests";
import { cancelReservation, createReservation, getEvents, modifyReservation } from "../../src/lib/reservations";
import { runRetention } from "../../src/lib/retention";
import { addDays, localDateTime } from "../../src/lib/time";
import { erase } from "../../src/lib/venue";
import { addWaitlist } from "../../src/lib/waitlist";
import { createWebhook, runWebhookDeliveries, type DeliveryDeps, type WebhookRequest } from "../../src/lib/webhooks";
import { check } from "./config";
import { type ErasedValueScenario, PEOPLE, erasedValueScenarioArb } from "./generators-erased-value";

const V = "erased-value";
const ZONE = "Europe/Madrid";
const DAY = 86_400_000;
const CLEAR = sql`TRUNCATE TABLE sent_emails, waitlist, waitlist_links, events, venue_sequences, tombstones, idempotency_keys, table_allocations, self_service_links, reservations, guest_audit, guest_blocklist, guests, blocked_data, blocked_data_access, webhook_endpoints, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`;

/** Tables that may hold an erased value on purpose: the blocked store, sealed with the operator's public key. */
const BLOCKED_STORE = new Set(["blocked_data"]);

// This run's tag. The phone numbers cannot carry letters, so they take five digits of it.
const RUN = randomBytes(4).toString("hex");
const RUN_DIGITS = String(10_000 + (randomBytes(4).readUInt32BE() % 90_000));
let iteration = 0;

type Sentinel = { token: string; digits: boolean; label: string };

async function clear() {
  await db.execute(CLEAR);
}
beforeAll(async () => {
  await migrateDb();
  await clear();
});
afterAll(clear);

// ---- the search -------------------------------------------------------------------------------------------------------

type Hit = { table: string; column: string; label: string; value: string };

async function searchableColumns(): Promise<Map<string, string[]>> {
  const { rows } = await db.execute<{ table_name: string; column_name: string }>(sql`
    select c.table_name, c.column_name
    from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
      and c.data_type in ('text', 'character varying', 'character', 'json', 'jsonb', 'ARRAY')
    order by c.table_name, c.ordinal_position`);
  const byTable = new Map<string, string[]>();
  for (const { table_name, column_name } of rows) byTable.set(table_name, [...(byTable.get(table_name) ?? []), column_name]);
  const { rows: all } = await db.execute<{ table_name: string }>(
    sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
  );
  for (const { table_name } of all) {
    if (!(table_name in EXPORT_PLAN)) throw new Error(`table ${table_name} has no entry in EXPORT_PLAN (lib/export.ts): classify it first`);
    if (!byTable.has(table_name)) byTable.set(table_name, []);
  }
  return byTable;
}

function matches(text: string, s: Sentinel): boolean {
  return s.digits ? text.replace(/\D/g, "").includes(s.token) : text.toLowerCase().includes(s.token);
}

async function searchDatabase(sentinels: Sentinel[]): Promise<Hit[]> {
  const hits: Hit[] = [];
  if (sentinels.length === 0) return hits;
  for (const [table, columns] of await searchableColumns()) {
    if (BLOCKED_STORE.has(table) || columns.length === 0) continue;
    const list = columns.map((c) => `"${c}"::text as "${c}"`).join(", ");
    const { rows } = await db.execute<Record<string, string | null>>(sql.raw(`select ${list} from "${table}"`));
    for (const row of rows) {
      for (const column of columns) {
        const value = row[column];
        if (value == null) continue;
        for (const s of sentinels) if (matches(value, s)) hits.push({ table, column, label: s.label, value: value.slice(0, 200) });
      }
    }
  }
  return hits;
}

// ---- the history ------------------------------------------------------------------------------------------------------

type Booking = {
  id: string;
  person: number;
  name: string;
  /** Every free-text token the booking ever carried, and the ones a modify replaced. */
  tokens: Map<string, string>;
  replaced: Set<string>;
  erasedByModel: boolean;
};
type WaitEntry = { id: string; person: number; name: string; erasedByModel: boolean };

async function run(scenario: ErasedValueScenario) {
  iteration += 1;
  await clear();
  await db.insert(venues).values({ enabled: true, id: V, timezone: ZONE, retentionDays: 30 });
  await db.insert(services).values({ venueId: V, name: "all", openStart: "00:00", openEnd: "23:59" });
  await db.insert(tables).values(Array.from({ length: 30 }, (_, i) => ({ venueId: V, id: `t${i}`, name: `T${i}`, seats: 4 })));

  const tag = `q${RUN}i${iteration}`;
  const phoneOf = (p: number) => `6${RUN_DIGITS}${String(iteration % 100).padStart(2, "0")}${p}`; // nine digits, Spanish mobile
  const contactOf = (p: number, loud = false) => {
    const raw = scenario.phones[p] ? `+34 ${phoneOf(p).replace(/(\d{3})(\d{3})(\d{3})/, "$1 $2 $3")}` : `${tag}p${p}z@example.com`;
    return loud ? raw.toUpperCase() : raw;
  };
  const contactSentinel = (p: number): Sentinel =>
    scenario.phones[p] ? { token: `34${phoneOf(p)}`, digits: true, label: `phone of person ${p}` } : { token: `${tag}p${p}z`, digits: false, label: `email of person ${p}` };
  const normalized = (p: number) => (scenario.phones[p] ? `+34${phoneOf(p)}` : `${tag}p${p}z@example.com`);

  const today = localDateTime(new Date(), ZONE).date;
  const bookings: Booking[] = [];
  const waits: WaitEntry[] = [];
  let counter = 0;
  const trail: string[] = [];
  const fail = (what: string, detail?: unknown): never => {
    throw new Error(`${what}\n${detail === undefined ? "" : JSON.stringify(detail, null, 1)}\nhistory:\n${trail.join("\n")}`);
  };

  // Who is merged into whom, read back from the guest records.
  async function parents(): Promise<Map<number, number>> {
    const { rows } = await db.execute<{ id: string; email: string | null; phone: string | null; merged_into: string | null }>(
      sql`select id, email, phone, merged_into from guests where venue_id = ${V}`,
    );
    const personOf = (r: { email: string | null; phone: string | null }) => {
      for (let p = 0; p < PEOPLE; p++) if (r.email === normalized(p) || r.phone === normalized(p)) return p;
      return -1;
    };
    const byId = new Map(rows.map((r) => [r.id, personOf(r)]));
    const out = new Map<number, number>();
    for (const r of rows) if (r.merged_into && byId.get(r.id)! >= 0 && (byId.get(r.merged_into) ?? -1) >= 0) out.set(byId.get(r.id)!, byId.get(r.merged_into)!);
    return out;
  }
  async function guestIdOf(p: number): Promise<string | null> {
    const { rows } = await db.execute<{ id: string }>(sql`select id from guests where venue_id = ${V} and (email = ${normalized(p)} or phone = ${normalized(p)})`);
    return rows[0]?.id ?? null;
  }
  const familyOf = (p: number, parent: Map<number, number>): number[] => {
    const inFamily = (q: number): boolean => {
      for (let at: number | undefined = q, hops = 0; at !== undefined && hops <= PEOPLE; at = parent.get(at), hops++) if (at === p) return true;
      return false;
    };
    return Array.from({ length: PEOPLE }, (_, q) => q).filter(inFamily);
  };

  const dietaryOf = (note: string) => ({ allergens: ["peanuts" as const], diets: [], note, consentVersion: null });
  const target = (n: number) => (bookings.length === 0 ? null : bookings[n % bookings.length]!);

  // A webhook that sees every event of the history; its deliveries are collected at the end.
  const policy = { allowInsecure: false, resolveHost: async () => [{ address: "93.184.215.14", family: 4 as const }] };
  const created = await createWebhook(db, V, "https://hook.example/h", policy);
  if (!created.ok) fail("webhook not created", created);
  const delivered: string[] = [];

  for (const [n, cmd] of scenario.commands.entries()) {
    trail.push(`${n}: ${JSON.stringify(cmd)}`);
    if (cmd.kind === "book") {
      counter += 1;
      const k = counter;
      const name = `Zed ${tag}n${k}z`;
      const tokens = new Map<string, string>([[`${tag}n${k}z`, "name"]]);
      const note = cmd.note ? `${tag}c${k}z` : "";
      const dietNote = cmd.diet ? `${tag}d${k}z` : "";
      if (note) tokens.set(note, "note");
      if (dietNote) tokens.set(dietNote, "dietary note");
      const date = cmd.when === "old" ? addDays(today, -120 - (k % 3)) : addDays(today, -5);
      const res = await createReservation(
        db,
        V,
        {
          date,
          time: "12:00",
          durationMinutes: 60,
          partySize: 2,
          tableIds: [`t${k % 30}`],
          guestName: name,
          guestContact: contactOf(cmd.person, cmd.typed === "loud" && !scenario.phones[cmd.person]),
          commentary: note,
          dietary: cmd.diet ? dietaryOf(dietNote) : null,
        },
        `book-${k}`,
      );
      if (res.ok) bookings.push({ id: res.id, person: cmd.person, name, tokens, replaced: new Set(), erasedByModel: false });
      else trail.push(`   refused: ${res.code}`);
    } else if (cmd.kind === "merge") {
      const [from, to] = [await guestIdOf(cmd.from), await guestIdOf(cmd.to)];
      if (from && to) {
        const res = await mergeGuest(db, V, from, to, `merge-${n}`, "property");
        trail.push(`   ${res.ok ? "merged" : `refused: ${res.code}`}`);
      }
    } else if (cmd.kind === "unmerge") {
      const id = await guestIdOf(cmd.person);
      if (id) {
        const res = await unmergeGuest(db, V, id, "property");
        trail.push(`   ${res.ok ? "unmerged" : `refused: ${res.code}`}`);
      }
    } else if (cmd.kind === "erase") {
      const family = familyOf(cmd.person, await parents());
      const id = cmd.by === "guest" ? await guestIdOf(cmd.person) : null;
      const answer = await erase(db, V, id ?? normalized(cmd.person), undefined, "property");
      trail.push(`   erased ${JSON.stringify(answer)} family ${family}`);
      for (const b of bookings) if (family.includes(b.person)) b.erasedByModel = true;
      for (const w of waits) if (family.includes(w.person)) w.erasedByModel = true;
    } else if (cmd.kind === "cancel") {
      const b = target(cmd.target);
      if (b) await cancelReservation(db, V, b.id, `cancel-${n}`, null);
    } else if (cmd.kind === "modify") {
      const b = target(cmd.target);
      if (!b) continue;
      counter += 1;
      const fresh = `${tag}${cmd.field === "commentary" ? "c" : "d"}${counter}m${n}z`;
      const input = cmd.field === "commentary" ? { commentary: fresh } : { dietary: dietaryOf(fresh) };
      const res = await modifyReservation(db, V, b.id, input, `modify-${n}`);
      if (res.ok) {
        const kind = cmd.field === "commentary" ? "note" : "dietary note";
        for (const [token, what] of b.tokens) if (what === kind) b.replaced.add(token);
        for (const token of b.replaced) b.tokens.delete(token);
        b.tokens.set(fresh, kind);
      } else trail.push(`   refused: ${res.code}`);
    } else if (cmd.kind === "wait") {
      counter += 1;
      const name = `Wanda ${tag}w${counter}z`;
      const res = await addWaitlist(db, V, { partySize: 2, guestName: name, guestContact: contactOf(cmd.person) }, `wait-${counter}`);
      if (res.ok) waits.push({ id: res.id, person: cmd.person, name: `${tag}w${counter}z`, erasedByModel: false });
    } else if (cmd.kind === "retention") {
      const now = cmd.at === "mid" ? new Date() : new Date(Date.now() + 400 * DAY);
      const result = await runRetention(db, now);
      if (result.failures.length > 0) fail("a retention step failed", result.failures);
    }
  }

  // What the database says is gone.
  const { rows: stored } = await db.execute<{ id: string; erased: boolean }>(sql`select id, erased from reservations where venue_id = ${V}`);
  const erasedInDb = new Set(stored.filter((r) => r.erased).map((r) => r.id));
  const { rows: waiting } = await db.execute<{ id: string }>(sql`select id from waitlist where venue_id = ${V}`);
  const stillWaiting = new Set(waiting.map((w) => w.id));

  const sentinels: Sentinel[] = [];
  const liveContact = new Set<number>();
  for (const b of bookings) {
    const gone = b.erasedByModel || erasedInDb.has(b.id);
    if (gone) for (const [token, what] of b.tokens) sentinels.push({ token, digits: false, label: `${what} of an erased booking` });
    else liveContact.add(b.person);
    for (const token of b.replaced) sentinels.push({ token, digits: false, label: "a note a modify replaced" });
    if (gone) for (const token of b.replaced) sentinels.push({ token, digits: false, label: "a note replaced on an erased booking" });
  }
  for (const w of waits) {
    if (w.erasedByModel || !stillWaiting.has(w.id)) sentinels.push({ token: w.name, digits: false, label: "name on an erased waitlist entry" });
    else liveContact.add(w.person);
  }
  const everBooked = new Set([...bookings.map((b) => b.person), ...waits.map((w) => w.person)]);
  for (const p of everBooked) if (!liveContact.has(p)) sentinels.push(contactSentinel(p));

  const hits = await searchDatabase(sentinels);
  if (hits.length > 0) fail("an erased value is still in the database", hits.slice(0, 8));

  // What a webhook receiver and an event reader get.
  const deps: DeliveryDeps = {
    ...policy,
    now: () => new Date(Date.now() + 60_000),
    fetch: async (request: WebhookRequest) => {
      delivered.push(request.body);
      return { status: 200 };
    },
  };
  for (let pass = 0; pass < 4; pass++) await runWebhookDeliveries(db, deps);
  const feed = JSON.stringify(await getEvents(db, V, 0, 1000));
  for (const [where, text] of [["a webhook delivery", delivered.join("\n")], ["the event feed", feed]] as const) {
    const found = sentinels.filter((s) => matches(text, s));
    if (found.length > 0) fail(`an erased value is in ${where}`, found.map((s) => s.label));
  }
}

describe("an erased value is nowhere (property)", () => {
  it("is in no text column outside the blocked store after any history", async () => {
    await check(
      fc.asyncProperty(erasedValueScenarioArb(16), async (scenario) => {
        await run(scenario);
      }),
      10,
      // A booking made with a merged guest's contact, then an unmerge, then erasing that guest: the booking kept its
      // name and contact (nightly run, fixed with unmerge moving such bookings back).
      [{ seed: 504758816, path: "37:0:1:3:1:4:5:4:5:5:5:5:5:5:5:5:5" }],
    );
    expect(true).toBe(true);
  }, 300_000);
});
