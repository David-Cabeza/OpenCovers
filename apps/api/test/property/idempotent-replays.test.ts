// Property 4 (plan 4.5): repeating a write with the same Idempotency-Key answers like the first call and writes
// nothing, however many other writes came in between; reusing a key for another request is refused with 400.
//
// "Answers like the first call" is C2 as corrected in #716: the same reservation, with the same id, in its current
// state, so the replay is compared with a GET made at the moment of the replay. Covers create, walk-in, modify
// (the no-op modify of H2 included), cancel and status.
//
// Kills B061 (a create replay refused after the rules moved) and the H2 regression of #716 (a no-op modify that did
// not store its key answered 409 when replayed). B143 is the same family for `dietary`; the stream sends no dietary
// body, so dietary.test.ts keeps it.
// B062 (cancel of an erased booking) needs erasure, which this stream does not generate.
// Reverting #716 (storing the no-op key only with `dietary`) fails it in two commands: create, then a no-op date modify.
// Looking up a create's key after the slot's rules (B061) fails it in two: create, replay.
// A key reused for the same kind of request on the same reservation with another body is a replay by design (the
// engine keys on kind and reservation, not on the body), so only another reservation or another kind is refused.
import fc from "fast-check";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../../src/app";
import { db } from "../../src/db/client";
import { migrateDb } from "../../src/db/migrate";
import { services, tables, venues } from "../../src/db/schema";
import { addKey } from "../../src/lib/api-keys";
import { addDays, localDateTime } from "../../src/lib/time";
import { check } from "./config";
import { type VenueConfig, timeOf, venueConfigArb } from "./generators";
import { type IdemCommand, idemCommandsArb, openMinute } from "./generators-idempotency";

const VENUE = "prop-idem";
const KEY = "prop-idem-admin";
const HEADERS = { apikey: KEY, "content-type": "application/json" };
const CLEAR = sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`;
const clear = async () => {
  await db.execute(CLEAR);
};

beforeAll(async () => {
  await migrateDb();
  await clear();
});
afterAll(clear);

type Kind = "create" | "walkin" | "modify" | "cancel" | "status";
type Sent = { kind: Kind; path: string; key: string; body: string | undefined; id: string };

async function run(config: VenueConfig, commands: IdemCommand[]) {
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
  const known: string[] = [];
  const sent: Sent[] = [];
  const trail: string[] = [];
  const fail = (what: string, detail?: unknown): never => {
    throw new Error(`${what}\n${detail === undefined ? "" : JSON.stringify(detail)}\nlast steps:\n${trail.slice(-10).join("\n")}`);
  };

  const call = async (method: string, path: string, body: string | undefined, key?: string) => {
    const res = await app.request(`/v1/venues/${VENUE}${path}`, { method, headers: key ? { ...HEADERS, "Idempotency-Key": key } : HEADERS, body });
    const text = await res.text();
    let json: any = {};
    try {
      json = JSON.parse(text);
    } catch {}
    trail.push(`${method} ${path} ${body ?? ""} key=${key?.slice(0, 4) ?? "-"} -> ${res.status} ${text.slice(0, 100)}`);
    if (res.status >= 500) fail("5xx answer", { path, body, status: res.status, text: text.slice(0, 300) });
    return { status: res.status, body: json };
  };

  const write = async (kind: Kind, path: string, body: unknown): Promise<Sent | undefined> => {
    const key = crypto.randomUUID();
    const text = body === undefined ? undefined : JSON.stringify(body);
    const res = await call("POST", path, text, key);
    if (res.status !== 200) return undefined;
    const entry: Sent = { kind, path, key, body: text, id: res.body.id };
    sent.push(entry);
    if (kind === "create" || kind === "walkin") known.push(entry.id);
    return entry;
  };

  // Everything a write could touch, as one value.
  const snapshot = async () =>
    JSON.stringify(
      (
        await db.execute(sql`select
          (select md5(coalesce(string_agg(r::text, '|' order by r.id), '')) from reservations r) reservations,
          (select md5(coalesce(string_agg(a::text, '|' order by a::text), '')) from table_allocations a) allocations,
          (select count(*) from events) events,
          (select count(*) from idempotency_keys) keys,
          (select count(*) from guests) guests,
          (select count(*) from tombstones) tombstones`)
      ).rows,
    );

  const replay = async (s: Sent, why: string) => {
    const before = await snapshot();
    const res = await call("POST", s.path, s.body, s.key);
    if (res.status !== 200) fail(`a replay (${why}) did not answer 200 like the first call`, { path: s.path, status: res.status, body: res.body });
    if (res.body.id !== s.id) fail(`a replay (${why}) answered another reservation`, { first: s.id, replay: res.body.id });
    const current = await call("GET", `/reservations/${s.id}`, undefined);
    if (JSON.stringify(res.body) !== JSON.stringify(current.body)) {
      fail(`a replay (${why}) is not the reservation in its current state`, { replay: res.body, current: current.body });
    }
    if (before !== (await snapshot())) fail(`a replay (${why}) wrote`, { path: s.path, key: s.key });
  };

  const refused = async (path: string, body: unknown, key: string, why: string) => {
    const before = await snapshot();
    const res = await call("POST", path, body === undefined ? undefined : JSON.stringify(body), key);
    if (res.status !== 400) fail(`a key reused for another request (${why}) was not refused with 400`, { path, status: res.status, body: res.body });
    if (before !== (await snapshot())) fail(`a refused key reuse (${why}) wrote`, { path });
  };

  for (const cmd of commands) {
    const target = () => known[("target" in cmd ? cmd.target : 0) % known.length]!;
    if (cmd.kind === "create") {
      await write("create", "/reservations", {
        date: addDays(day, cmd.dayOffset),
        time: timeOf(openMinute(config, cmd.minute)),
        partySize: cmd.partySize,
        ...(cmd.tables.length ? { tables: pickTables(cmd.tables) } : {}),
        ...(cmd.guest === null ? {} : { guest: { name: "G", contact: `g${cmd.guest}@example.com` } }),
      });
    } else if (cmd.kind === "walkin") {
      await write("walkin", "/reservations/walk-in", { partySize: cmd.partySize, ...(cmd.tables.length ? { tables: pickTables(cmd.tables) } : {}) });
    } else if (known.length === 0 && cmd.kind !== "replay" && cmd.kind !== "reuse") {
      continue;
    } else if (cmd.kind === "modify") {
      const id = target();
      const change: Record<string, unknown> = {
        party: { partySize: 1 + (cmd.value % 9) },
        tables: { tables: pickTables(cmd.tables) },
        time: { time: timeOf(openMinute(config, cmd.value)) },
        date: { date: addDays(day, cmd.value % 2) },
        commentary: { commentary: `note ${cmd.value % 9}` },
        zone: { zone: cmd.value % 2 ? "terrace" : "" },
        party_tables: { partySize: 1 + (cmd.value % 9), tables: pickTables(cmd.tables) },
      }[cmd.change]!;
      // time, date and zone need the current version; read it so the call is valid.
      const cur = await call("GET", `/reservations/${id}`, undefined);
      await write("modify", `/reservations/${id}/modify`, { ...change, ...(["time", "date", "zone"].includes(cmd.change) ? { version: cur.body.version } : {}) });
    } else if (cmd.kind === "noop") {
      const id = target();
      const cur = await call("GET", `/reservations/${id}`, undefined);
      // time and date carry the version, so a replay sent after another write fails on it unless the key was stored.
      if (cur.status === 200) {
        const body = cmd.field === "partySize" ? { partySize: cur.body.partySize } : { [cmd.field]: cur.body[cmd.field], version: cur.body.version };
        await write("modify", `/reservations/${id}/modify`, body);
      }
    } else if (cmd.kind === "cancel") {
      await write("cancel", `/reservations/${target()}/cancel`, undefined);
    } else if (cmd.kind === "status") {
      await write("status", `/reservations/${target()}/status`, { status: cmd.to });
    } else if (cmd.kind === "replay") {
      if (sent.length > 0) await replay(sent[cmd.target % sent.length]!, "between writes");
    } else if (cmd.kind === "reuse" && sent.length > 0) {
      const s = sent[cmd.target % sent.length]!;
      if (cmd.how === "other_reservation") {
        const other = known.find((k) => k !== s.id);
        if (!other) continue;
        if (s.kind === "modify") await refused(`/reservations/${other}/modify`, { commentary: "reuse" }, s.key, "other reservation, modify");
        else if (s.kind === "cancel") await refused(`/reservations/${other}/cancel`, undefined, s.key, "other reservation, cancel");
        else if (s.kind === "status") await refused(`/reservations/${other}/status`, { status: "no_show" }, s.key, "other reservation, status");
      } else if (s.kind === "create" || s.kind === "walkin" || s.kind === "modify" || s.kind === "status") {
        await refused(`/reservations/${s.id}/cancel`, undefined, s.key, `${s.kind} key on a cancel`);
      } else {
        await refused(`/reservations/${s.id}/status`, { status: "seated" }, s.key, "cancel key on a status change");
      }
    }
  }
  // Another write on every reservation, so each first call is replayed after the version moved, then every first call
  // still answers as it did.
  for (const id of known) await write("modify", `/reservations/${id}/modify`, { commentary: `bump ${sent.length}` });
  // And the rules moved: no service is open any more, so a create sent now would be refused (B061).
  await db.delete(services);
  for (const s of sent) await replay(s, "after the whole sequence");
}

describe("idempotent replays (property)", () => {
  it("a replay answers like the first call and writes nothing; a key reused for another request is refused", async () => {
    await check(
      fc.asyncProperty(venueConfigArb, idemCommandsArb(14), async (config, commands) => {
        await run(config, commands);
      }),
      8,
    );
    expect(true).toBe(true);
  }, 300_000);
});
