// Property 2 (plan 4.5): after every command of every sequence, the state invariants of test/invariants.ts hold, no
// answer is a 5xx, a stored row matches the model of what was done to it, and a replay changes nothing.
//
// Kills B008 (attended and no-show kept the table allocated), B079 (status change did not lock the row), B171 (modify
// with `tables: []` skipped the capacity limit) and B039 (double seating). Everything goes through `app.request`, as
// the other tests do, so validation, engine and database are all in the run.
//
// The venue and its rows are written by the generators' configuration only; every run starts from empty tables and the
// file leaves them empty, so the suite's own sweep after each test finds nothing of ours.
import fc from "fast-check";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../../src/app";
import { db } from "../../src/db/client";
import { migrateDb } from "../../src/db/migrate";
import { services, tables, venues } from "../../src/db/schema";
import { addKey } from "../../src/lib/api-keys";
import { addDays, localDateTime } from "../../src/lib/time";
import { CHECKS } from "../invariants";
import { check } from "./config";
import { type Command, type VenueConfig, commandsArb, timeOf, venueConfigArb } from "./generators";

const VENUE = "prop";
const KEY = "prop-admin";
const HEADERS = { apikey: KEY, "content-type": "application/json" };
const CLEAR = sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`;

async function clear() {
  await db.execute(CLEAR);
}

beforeAll(async () => {
  await migrateDb();
  await clear();
});
afterAll(clear);

type Known = { id: string; version: number; status: string; walkIn?: true };
type Sent = { path: string; key: string; body: string; status: number };

async function run(config: VenueConfig, commands: Command[]) {
  await clear();
  await db.insert(venues).values({
    enabled: true,
    id: VENUE,
    timezone: config.timezone,
    overbookingCeiling: config.overbookingCeiling,
    maxActivePerGuestPerDay: config.maxActivePerGuestPerDay,
    slotIntervalMinutes: config.slotIntervalMinutes,
  });
  await db.insert(services).values(config.services.map((s) => ({ venueId: VENUE, ...s })));
  await db.insert(tables).values(config.tables.map((t) => ({ venueId: VENUE, name: t.id, ...t })));
  await addKey(db, KEY, "prop", [VENUE], "admin");

  // Days that are over, so that a move to `seated` is taken and not refused as of a day to come (C156).
  const day = addDays(localDateTime(new Date(), config.timezone).date, -5);
  const tableIds = config.tables.map((t) => t.id);
  const pickTables = (picks: number[]) => [...new Set(picks.map((p) => tableIds[p % tableIds.length]!))];
  const known: Known[] = [];
  const sent: Sent[] = [];
  const trail: string[] = [];

  const fail = (what: string, detail?: unknown): never => {
    throw new Error(`${what}\n${detail === undefined ? "" : JSON.stringify(detail)}\nlast commands:\n${trail.slice(-8).join("\n")}`);
  };

  const post = async (path: string, body: unknown, key = crypto.randomUUID()) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const res = await app.request(`/v1/venues/${VENUE}${path}`, { method: "POST", headers: { ...HEADERS, "Idempotency-Key": key }, body: text });
    const answer = await res.text();
    trail.push(`POST ${path} ${text ?? ""} -> ${res.status} ${answer.slice(0, 120)}`);
    if (res.status >= 500) fail("5xx answer", { path, body, status: res.status, answer: answer.slice(0, 300) });
    if (res.status === 200) sent.push({ path, key, body: text ?? "", status: res.status });
    let json: any = {};
    try {
      json = JSON.parse(answer);
    } catch {}
    return { status: res.status, body: json };
  };

  for (const cmd of commands) {
    const target = () => known[("target" in cmd ? cmd.target : 0) % known.length];
    const guest = (n: number | null) => (n === null ? {} : { guest: { name: "G", contact: `g${n}@example.com` } });
    const named = (picks: number[]) => (picks.length === 0 ? {} : { tables: pickTables(picks) });

    if (cmd.kind === "create") {
      const res = await post("/reservations", {
        date: addDays(day, cmd.dayOffset),
        time: timeOf(cmd.minute),
        partySize: cmd.partySize,
        ...named(cmd.tables),
        ...guest(cmd.guest),
      });
      if (res.status === 200) {
        if (res.body.version !== 1) fail("a new reservation does not start at version 1", res.body);
        known.push({ id: res.body.id, version: 1, status: res.body.status });
      }
    } else if (cmd.kind === "walkin") {
      const res = await post("/reservations/walk-in", { partySize: cmd.partySize, ...named(cmd.tables) });
      if (res.status === 200) known.push({ id: res.body.id, version: res.body.version, status: res.body.status, walkIn: true });
    } else if (known.length === 0) {
      continue;
    } else if (cmd.kind === "modify") {
      const m = target()!;
      const change: Record<string, unknown> = {
        party: { partySize: 1 + (cmd.value % 9) },
        tables: { tables: pickTables(cmd.tables) },
        time: { time: timeOf(cmd.value), version: m.version },
        date: { date: addDays(day, cmd.value % 2), version: m.version },
        commentary: { commentary: `note ${cmd.value % 9}` },
        zone: { zone: cmd.value % 2 ? "terrace" : "", version: m.version },
        party_tables: { partySize: 1 + (cmd.value % 9), tables: pickTables(cmd.tables) },
      }[cmd.change]!;
      const res = await post(`/reservations/${m.id}/modify`, change);
      if (res.status === 200) {
        if (res.body.version !== m.version && res.body.version !== m.version + 1) fail("modify jumped the version", { before: m.version, after: res.body.version });
        m.version = res.body.version;
        m.status = res.body.status ?? m.status;
      }
    } else if (cmd.kind === "cancel") {
      const m = target()!;
      const legal = m.status === "booked" || m.status === "seated";
      const res = await post(`/reservations/${m.id}/cancel`, undefined);
      if (res.status === 200) {
        if (!legal) fail("a cancel of a visit that is over was accepted", { from: m.status });
        m.version += 1;
        m.status = "cancelled";
      } else if (legal && res.status !== 404) fail("cancel of a live reservation refused", { status: res.status, body: res.body, model: m });
    } else if (cmd.kind === "status") {
      const m = target()!;
      const legal =
        (cmd.to === "seated" && m.status === "booked") ||
        (cmd.to === "attended" && m.status === "seated") ||
        (cmd.to === "no_show" && m.status === "booked");
      const res = await post(`/reservations/${m.id}/status`, { status: cmd.to });
      if (res.status === 200) {
        if (!legal) fail("an illegal status transition was accepted", { from: m.status, to: cmd.to });
        m.version += 1;
        m.status = cmd.to;
      }
    } else if (cmd.kind === "undo") {
      const m = target()!;
      const to = { no_show: "booked", attended: "seated", seated: m.walkIn ? undefined : "booked" }[m.status];
      const res = await post(`/reservations/${m.id}/status/undo`, { version: m.version });
      if (res.status === 200) {
        if (res.body.status !== to) fail("an undo gave back another status", { model: m, body: res.body });
        m.version += 1;
        m.status = res.body.status;
      } else if (m.status === "seated" && to) fail("the undo of a seating was refused", { status: res.status, body: res.body, model: m });
    } else if (cmd.kind === "replay" && sent.length > 0) {
      const s = sent[cmd.target % sent.length]!;
      const count = async () => (await db.execute(sql`select (select count(*) from events) e, (select count(*) from reservations) r, (select coalesce(sum(version),0) from reservations) v`)).rows;
      const before = await count();
      const res = await app.request(`/v1/venues/${VENUE}${s.path}`, { method: "POST", headers: { ...HEADERS, "Idempotency-Key": s.key }, body: s.body === "" ? undefined : s.body });
      await res.text();
      trail.push(`REPLAY ${s.path} -> ${res.status}`);
      if (res.status >= 500) fail("5xx answer to a replay", { path: s.path, status: res.status });
      if (JSON.stringify(before) !== JSON.stringify(await count())) fail("a replay wrote", { path: s.path });
    }

    for (const [name, text] of Object.entries(CHECKS)) {
      const rows = await db.execute(sql.raw(`select * from (${text}) q limit 3`));
      if (rows.rows.length > 0) fail(`state invariant broken: ${name}`, rows.rows);
    }
    for (const m of known) {
      const [row] = (await db.execute(sql`select version, status from reservations where id = ${m.id}`)).rows as { version: number; status: string }[];
      if (!row || row.version !== m.version || row.status !== m.status) fail("the stored row differs from the model", { id: m.id, model: m, row });
    }
  }
}

describe("state invariants (property)", () => {
  it("hold after every command of every sequence", async () => {
    await check(
      fc.asyncProperty(venueConfigArb, commandsArb(14), async (config, commands) => {
        await run(config, commands);
      }),
      12,
    );
    expect(true).toBe(true);
  }, 300_000);
});
