// C143: every error a tool can get, provoked against the real API through the real MCP server, and its `Next:` followed.
// A proxy between the two loses the request or the answer, or answers in the API's place.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { serve, type ServerType } from "@hono/node-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { and, count, eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.RATE_LIMIT = "on";
  process.env.RATE_LIMIT_STAFF_AVAILABILITY = "20/5s";
});

import { NEXT } from "../../mcp/src/fail";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { events, reservations, services, tableAllocations, tables, user, venues, waitlist } from "../src/db/schema";
import { provisionSandbox } from "../src/demo/provision";
import { DEMO_TEMPLATE, nightAhead } from "../src/demo/template";
import { addKey } from "../src/lib/api-keys";
import { addToBlocklist, blocklistKeys } from "../src/lib/blocklist";
import { ERRORS, errorBody } from "../src/lib/errors";
import { addDays, localDateTime } from "../src/lib/time";

const TIMEZONE = "Europe/Madrid";
const TODAY = localDateTime(new Date(), TIMEZONE).date;
const DATE = addDays(TODAY, 7);
/** A booking to be seated is of a day that has come: one of a later day is refused (C159). */
const YESTERDAY = addDays(TODAY, -1);
const NAME = "Nombre Inventado";
const CONTACT = "comensal.inventado@example.com";
const NOTE = "celebran un aniversario";

// Codes of the API that no tool can get, so they need no `Next:`. A new code goes here, with why, or in NEXT.
const SESSION_ROUTES = "only the routes of a staff session or an invitation answer it";
const NO_TOOL = "no tool calls a route that answers it";
const NOT_EMITTED = "in the vocabulary, but no route answers it";
const NOT_THROUGH_MCP: Record<string, string> = {
  invalid_invitation: SESSION_ROUTES,
  invitation_not_found: SESSION_ROUTES,
  invitation_redeemed: SESSION_ROUTES,
  member_not_found: SESSION_ROUTES,
  last_admin: SESSION_ROUTES,
  venue_creation_closed: SESSION_ROUTES,
  unsupported_media_type: SESSION_ROUTES,
  guest_not_found: NO_TOOL,
  guest_merged: NO_TOOL,
  guest_not_merged: NO_TOOL,
  unmerge_unavailable: NO_TOOL,
  table_not_found: NO_TOOL,
  floor_item_not_found: NO_TOOL,
  public_profile_incomplete: NO_TOOL,
  key_conflict: NO_TOOL,
  already_exists: NO_TOOL,
  webhook_not_found: NO_TOOL,
  webhook_url_rejected: NO_TOOL,
  webhook_limit_reached: NO_TOOL,
  blocklist_entry_not_found: NO_TOOL,
  blocklist_limit_reached: NO_TOOL,
  online_booking_incomplete: NO_TOOL,
  online_booking_limit: NO_TOOL,
  self_service_link_invalid: NO_TOOL,
  self_service_closed: NO_TOOL,
  waitlist_unavailable: NO_TOOL,
  privacy_notice_required: NO_TOOL,
  email_identity_changed: NO_TOOL,
  logo_too_large: NO_TOOL,
  logo_unsupported_type: NO_TOOL,
  logo_bad_dimensions: NO_TOOL,
  logo_upload_unavailable: NO_TOOL,
  email_required: NOT_EMITTED,
  confirmation_required: NOT_EMITTED,
  approval_required: NOT_EMITTED,
  stale_second_factor: NOT_EMITTED,
};

type Fault =
  | { kind: "drop-before" }
  | { kind: "drop-after" }
  | { kind: "answer"; forward: boolean; status: number; body: string }
  | { kind: "change"; change: (body: Record<string, unknown>) => Record<string, unknown> };

type Table = { id: string; occupied: boolean };
type Booking = { id: string; status: string; version: number; date: string; time: string; tables: string[] };
type Result = { failed: boolean; text: string };

let api: ServerType;
let proxy: Server;
let fault: Fault | undefined;
let writer: Client;
let reader: Client;
let admin: Client;
let stranger: Client;
let writerKey: string;
const clients: Client[] = [];
const errors: string[] = [];
const provoked = new Set<string>();

/** The next request, and only it, meets the fault. */
function inject(next: Fault) {
  fault = next;
}

async function startProxy(apiUrl: string) {
  proxy = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const met = fault;
    fault = undefined;
    const answer = (status: number, body: string, retryAfter?: string | null) => {
      res.writeHead(status, { "content-type": "application/json", ...(retryAfter ? { "retry-after": retryAfter } : {}) });
      res.end(body);
    };
    if (met?.kind === "drop-before") return void req.socket.destroy();
    if (met?.kind === "answer" && !met.forward) return answer(met.status, met.body);
    let body = Buffer.concat(chunks).toString();
    if (met?.kind === "change") body = JSON.stringify(met.change(JSON.parse(body)));
    const headers = { ...req.headers } as Record<string, string>;
    for (const name of ["host", "connection", "content-length"]) delete headers[name];
    const real = await fetch(`${apiUrl}${req.url}`, { method: req.method, headers, body: body === "" ? undefined : body });
    const text = await real.text();
    if (met?.kind === "drop-after") return void req.socket.destroy();
    if (met?.kind === "answer") return answer(met.status, met.body);
    answer(real.status, text, real.headers.get("retry-after"));
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
}

async function connect(baseUrl: string, apiKey: string) {
  const client = new Client({ name: "errors", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: "node_modules/.bin/tsx",
      args: ["src/index.ts"],
      cwd: path.resolve(import.meta.dirname, "../../mcp"),
      env: { OPENCOVERS_BASE_URL: baseUrl, OPENCOVERS_API_KEY: apiKey },
    }),
  );
  clients.push(client);
  return client;
}

async function call(agent: Client, name: string, args: Record<string, unknown> = {}): Promise<Result> {
  const result = await agent.callTool({ name, arguments: args });
  const [content] = result.content as { text: string }[];
  if (result.isError !== true) return { failed: false, text: content.text };
  errors.push(content.text);
  const code = /^(?:API error \d+|No usable answer[^:]*): ([a-z0-9_]+)/.exec(content.text)?.[1];
  if (code) provoked.add(code);
  return { failed: true, text: content.text };
}

async function ok<T = any>(agent: Client, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { failed, text } = await call(agent, name, args);
  if (failed) throw new Error(`${name} failed: ${text}`);
  return JSON.parse(text) as T;
}

/** The call fails with exactly this first line and one `Next:` line holding the instruction the test goes on to follow. */
async function refused(agent: Client, name: string, args: Record<string, unknown>, head: string, instruction: string) {
  const { failed, text } = await call(agent, name, args);
  expect(failed, `${name} answered: ${text}`).toBe(true);
  const [first, next, ...rest] = text.split("\n");
  expect(first).toBe(head);
  expect(next.startsWith("Next: "), text).toBe(true);
  expect(next).toContain(instruction);
  expect(rest).toEqual([]);
  return next;
}

const UNNAMED_LIMIT = "This error does not say which limit refused the party, so do not tell the person why. Do not make a second booking";

const apiError = (status: number, code: string, suffix = " (not retryable)") => `API error ${status}: ${code}${suffix}`;

async function venue(id: string, over: Partial<typeof venues.$inferInsert> = {}, hours = ["19:00", "23:00"], service = {}) {
  await db.insert(venues).values({ id, name: id, timezone: TIMEZONE, enabled: true, ...over });
  await db.insert(services).values({ venueId: id, name: "dinner", openStart: hours[0], openEnd: hours[1], ...service });
  await db.insert(tables).values([
    { id: "t1", venueId: id, name: "T1", seats: 2 },
    { id: "t2", venueId: id, name: "T2", seats: 2 },
  ]);
  return id;
}

const booking = (venueId: string, over: Record<string, unknown> = {}) => ({
  venueId,
  date: DATE,
  time: "19:00",
  partySize: 2,
  guestName: NAME,
  guestContact: CONTACT,
  commentary: NOTE,
  ...over,
});

/** Everything a tool can write at a venue, so that a second booking or a second change cannot pass unseen. */
async function state(venueId: string) {
  const booked = await db.select().from(reservations).where(eq(reservations.venueId, venueId));
  const held = await db.select().from(tableAllocations).where(eq(tableAllocations.venueId, venueId));
  const waiting = await db.select().from(waitlist).where(eq(waitlist.venueId, venueId));
  const [{ n }] = await db.select({ n: count() }).from(events).where(eq(events.venueId, venueId));
  return {
    bookings: booked.map((r) => `${r.id} ${r.status} v${r.version} ${r.partySize}`).sort(),
    tables: held.map((a) => `${a.reservationId} ${a.tableId}`).sort(),
    waiting: waiting.map((w) => `${w.id} ${w.status}`).sort(),
    events: n,
  };
}

const bookedAt = async (venueId: string) => (await state(venueId)).bookings.length;

const freeSlot = async (venueId: string, date: string, partySize: number, not: string) => {
  const body = await ok<{ availability: Record<string, { time: string; available: boolean }[]> }>(writer, "reservation.availability", {
    venueId,
    date,
    partySize,
  });
  return Object.values(body.availability).flat().find((s) => s.available && s.time !== not);
};

const freeTables = async (venueId: string) =>
  (await ok<{ tables: Table[] }>(writer, "venue.floor", { venueId })).tables.filter((t) => !t.occupied).map((t) => t.id);

const keyIn = (text: string) => /idempotencyKey "([^"]+)"/.exec(text)![1]!;

async function venueIds() {
  return (await ok<{ venues: { id: string }[] }>(writer, "venue.list")).venues.map((v) => v.id);
}

const VENUES = [
  "main", "party", "rules", "cap", "closed", "notice", "declined", "wait", "walk", "soon", "grow", "seats", "big", "move", "queue", "events", "limited", "busy", "cut", "sat",
].map((id) => `err-${id}`);

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE demo_sandbox, account, session, "user", venue_memberships, sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, guest_blocklist, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
  await venue("err-main");
  await venue("err-party", {}, undefined, { minPartySize: 2, maxPartySize: 4 });
  await venue("err-rules", { maxAdvanceDays: 30, blockedDates: [{ from: addDays(TODAY, 12), to: addDays(TODAY, 12) }] });
  await venue("err-cap", { maxActivePerGuestPerDay: 1 });
  await venue("err-closed", { enabled: false });
  await venue("err-notice", { enabled: false });
  await venue("err-declined");
  await venue("err-wait", {}, ["00:00", "24:00"]);
  await venue("err-walk", {}, ["00:00", "24:00"]);
  await venue("err-soon", {}, ["00:00", "24:00"]);
  await venue("err-grow", {}, ["00:00", "24:00"]);
  await venue("err-seats");
  await venue("err-big", { overbookingCeiling: 10 });
  for (const id of ["err-grow", "err-seats", "err-big"]) await db.execute(sql`UPDATE tables SET seats = 4 WHERE venue_id = ${id} AND id = 't2'`);
  for (const id of ["err-move", "err-queue"]) {
    await venue(id, {}, ["00:00", "24:00"]);
    await db.execute(sql`UPDATE tables SET zone = 'Terraza' WHERE venue_id = ${id} AND id = 't1'`);
    await db.execute(sql`UPDATE tables SET zone = 'Sala', seats = 4 WHERE venue_id = ${id} AND id = 't2'`);
  }
  await venue("err-events");
  await venue("err-limited");
  await venue("err-busy");
  await venue("err-cut", {}, ["00:00", "24:00"]);
  await venue("err-sat", {}, ["00:00", "24:00"]);

  writerKey = crypto.randomUUID();
  const readerKey = crypto.randomUUID();
  const adminKey = crypto.randomUUID();
  await addKey(db, writerKey, "errors-writer", VENUES, "write");
  await addKey(db, readerKey, "errors-reader", ["err-main"], "read");
  await addKey(db, adminKey, "errors-admin", ["err-notice", "err-cut"], "admin");

  const port = await new Promise<number>((resolve) => {
    api = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info: AddressInfo) => resolve(info.port));
  });
  const baseUrl = await startProxy(`http://127.0.0.1:${port}`);
  [writer, reader, admin, stranger] = await Promise.all(
    [writerKey, readerKey, adminKey, "not-a-key"].map((key) => connect(baseUrl, key)),
  );
});

// A fault a failed test did not spend must not meet the next one.
beforeEach(() => {
  fault = undefined;
});

afterAll(async () => {
  await Promise.all(clients.map((client) => client.close()));
  proxy?.close();
  api?.close();
  delete process.env.RATE_LIMIT_STAFF_AVAILABILITY;
  process.env.RATE_LIMIT = "off";
});

describe("the codes of the API and their Next (C143)", () => {
  it("has a Next for every code a tool can get, and a reason for every other", () => {
    const codes = Object.keys(ERRORS);
    expect(codes.filter((code) => !Object.hasOwn(NEXT, code) && !Object.hasOwn(NOT_THROUGH_MCP, code))).toEqual([]);
    expect(Object.keys(NOT_THROUGH_MCP).filter((code) => Object.hasOwn(NEXT, code) || !codes.includes(code))).toEqual([]);
    // Outside the contract: the hosted demo's own code.
    expect(Object.keys(NEXT).filter((code) => !codes.includes(code))).toEqual(["demo_limit_reached"]);
  });
});

describe("a refused call, and its Next followed (C143)", () => {
  it("names a wrong, a missing and an unknown field, and takes the corrected call", async () => {
    const venueId = "err-main";
    const before = await state(venueId);
    const instruction = "Correct the fields named above and send the call again: missing means add it, invalid means change its value, unknown means leave it out.";

    await refused(writer, "reservation.create", booking(venueId, { date: "12/11/2026" }), apiError(400, "invalid_request", " (not retryable) (fields: date invalid)"), instruction);
    inject({ kind: "change", change: ({ partySize: _, ...body }) => body });
    await refused(writer, "reservation.create", booking(venueId), apiError(400, "invalid_request", " (not retryable) (fields: partySize missing)"), instruction);
    inject({ kind: "change", change: (body) => ({ ...body, pax: 2 }) });
    await refused(writer, "reservation.create", booking(venueId), apiError(400, "invalid_request", " (not retryable) (fields: pax unknown)"), instruction);
    await refused(writer, "reservation.events", { venueId, cursor: "bogus" }, apiError(400, "invalid_request", " (not retryable) (fields: cursor invalid)"), instruction);
    expect(await state(venueId)).toEqual(before);

    await ok(writer, "reservation.create", booking(venueId, { date: addDays(TODAY, 20) }));
    expect(await bookedAt(venueId)).toBe(before.bookings.length + 1);
  });

  it("says what to check when no field is named: a key used by another write", async () => {
    const venueId = "err-main";
    const instruction = "Check every argument against the tool's description. If you chose the idempotencyKey and already used it for another write, send a new one.";
    const made = await ok<Booking>(writer, "reservation.create", booking(venueId, { date: addDays(TODAY, 21), idempotencyKey: "one-key" }));
    await refused(writer, "reservation.cancel", { venueId, id: made.id, idempotencyKey: "one-key" }, apiError(400, "invalid_request"), instruction);
    expect((await ok<Booking>(writer, "reservation.cancel", { venueId, id: made.id, idempotencyKey: "another-key" })).status).toBe("cancelled");
  });

  it("stops on a bad key or a role that may not", async () => {
    const venueId = "err-main";
    const before = await state(venueId);
    await refused(stranger, "venue.list", {}, apiError(401, "unauthorized"), "Stop and tell the person.");
    await refused(reader, "reservation.create", booking(venueId), apiError(403, "forbidden"), "Stop and tell the person.");
    await refused(writer, "venue.setConfig", { venueId, enabled: false }, apiError(403, "forbidden"), "Stop and tell the person.");
    expect(await state(venueId)).toEqual(before);
  });

  it("sends a wrong id back to the list it comes from", async () => {
    await refused(writer, "reservation.agenda", { venueId: "casa-maria", date: DATE }, apiError(404, "venue_not_found"), "Call venue.list and take venueId from it.");
    expect(await venueIds()).toContain("err-main");

    const venueId = "err-main";
    await refused(writer, "reservation.get", { venueId, id: "nope" }, apiError(404, "reservation_not_found"), "Take the id from reservation.agenda or reservation.search.");
    const made = await ok<Booking>(writer, "reservation.create", booking(venueId, { date: addDays(TODAY, 22) }));
    const agenda = await ok<{ reservations: Booking[] }>(writer, "reservation.agenda", { venueId, date: addDays(TODAY, 22) });
    expect(agenda.reservations.map((r) => r.id)).toEqual([made.id]);

    await ok(writer, "waitlist.add", { venueId: "err-wait", partySize: 2, guestName: NAME, guestContact: CONTACT });
    await refused(writer, "waitlist.cancel", { venueId: "err-wait", id: "nope" }, apiError(404, "waitlist_entry_not_found"), "Take the id from waitlist.list.");
    const { entries } = await ok<{ entries: { id: string }[] }>(writer, "waitlist.list", { venueId: "err-wait" });
    await ok(writer, "waitlist.seat", { venueId: "err-wait", id: entries[0]!.id });
    const seated = await state("err-wait");
    await refused(writer, "waitlist.seat", { venueId: "err-wait", id: entries[0]!.id }, apiError(409, "invalid_transition"), "Read it with reservation.get, or waitlist.list");
    await ok(writer, "waitlist.list", { venueId: "err-wait" });
    expect(await state("err-wait")).toEqual(seated);
  });

  it("reads a booking again after a version or status refusal, and writes it once", async () => {
    const venueId = "err-main";
    const made = await ok<Booking>(writer, "reservation.create", booking(venueId, { date: YESTERDAY }));
    await ok(writer, "reservation.modify", { venueId, id: made.id, commentary: "trona", version: 1 });

    await refused(writer, "reservation.modify", { venueId, id: made.id, partySize: 1, version: 1 }, apiError(409, "reservation_changed"), "Read the reservation again with reservation.get.");
    const read = await ok<Booking>(writer, "reservation.get", { venueId, id: made.id });
    expect(read.version).toBe(2);
    expect((await ok<Booking>(writer, "reservation.modify", { venueId, id: made.id, partySize: 1, version: read.version })).version).toBe(3);

    await ok(writer, "reservation.status", { venueId, id: made.id, status: "seated" });
    await ok(writer, "reservation.status", { venueId, id: made.id, status: "attended" });
    const attended = await state(venueId);
    await refused(writer, "reservation.status", { venueId, id: made.id, status: "seated" }, apiError(409, "invalid_transition"), "Read it with reservation.get");
    expect((await ok<Booking>(writer, "reservation.get", { venueId, id: made.id })).status).toBe("attended");
    expect(await state(venueId)).toEqual(attended);

    const other = await ok<Booking>(writer, "reservation.create", booking(venueId, { date: addDays(TODAY, 24) }));
    await ok(writer, "reservation.cancel", { venueId, id: other.id });
    const cancelled = await state(venueId);
    await refused(writer, "reservation.cancel", { venueId, id: other.id }, apiError(409, "already_cancelled"), "There is nothing more to do");
    expect(await state(venueId)).toEqual(cancelled);
  });

  it("offers another time for a table that is taken", async () => {
    const venueId = "err-main";
    const date = addDays(TODAY, 25);
    await ok(writer, "reservation.create", booking(venueId, { date, tables: ["t1"] }));
    const other = booking(venueId, { date, tables: ["t1"], guestContact: "otra@example.com" });
    const before = await bookedAt(venueId);

    await refused(writer, "reservation.create", other, apiError(409, "slot_taken"), "call reservation.availability (with reservationId when you are moving a booking), offer another time");
    const { time } = (await freeSlot(venueId, date, 2, "19:00"))!;
    await ok(writer, "reservation.create", { ...other, time, tables: undefined });
    expect(await bookedAt(venueId)).toBe(before + 1);
  });

  it("offers another time for a full one, without splitting the party", async () => {
    const venueId = "err-main";
    const date = addDays(TODAY, 26);
    for (const guestContact of ["a@example.com", "b@example.com"]) {
      await ok(writer, "reservation.create", booking(venueId, { date, guestContact }));
    }
    const full = await state(venueId);

    await refused(writer, "reservation.create", booking(venueId, { date }), apiError(409, "no_suitable_table"), "call reservation.availability for the same date and party size");
    expect(await state(venueId)).toEqual(full);
    const { time } = (await freeSlot(venueId, date, 2, "19:00"))!;
    await ok(writer, "reservation.create", booking(venueId, { date, time }));
    expect(await bookedAt(venueId)).toBe(full.bookings.length + 1);
  });

  it.each([
    ["a taken table", "slot_taken", 409],
    ["a time outside the hours", "outside_hours", 400],
  ] as const)("moves a booking after %s, without making a second one", async (_, code, status) => {
    const venueId = "err-main";
    const date = addDays(TODAY, code === "slot_taken" ? 27 : 28);
    await ok(writer, "reservation.create", booking(venueId, { date, time: "21:00", tables: ["t1"], guestContact: "a@example.com" }));
    const moving = await ok<Booking>(writer, "reservation.create", booking(venueId, { date, tables: ["t2"] }));
    const move = { venueId, id: moving.id, version: moving.version };
    const before = await bookedAt(venueId);

    const refusedMove = code === "slot_taken" ? { ...move, time: "21:00", tables: ["t1"] } : { ...move, time: "17:00" };
    await refused(writer, "reservation.modify", refusedMove, apiError(status, code), "change it with reservation.modify and its version, and never make a second one.");
    const slots = await ok<{ availability: Record<string, { time: string; available: boolean }[]> }>(writer, "reservation.availability", {
      venueId,
      date,
      partySize: 2,
      reservationId: moving.id,
    });
    const { time } = Object.values(slots.availability).flat().find((s) => s.available && s.time !== "19:00")!;
    expect((await ok<Booking>(writer, "reservation.modify", { ...move, time })).id).toBe(moving.id);
    expect(await bookedAt(venueId)).toBe(before);
  });

  it("seats a walk-in without naming a table after the one named is taken", async () => {
    const venueId = "err-walk";
    await ok(writer, "reservation.walk_in", { venueId, partySize: 2, tables: ["t1"] });
    const before = await state(venueId);

    await refused(writer, "reservation.walk_in", { venueId, partySize: 2, tables: ["t1"] }, apiError(409, "slot_taken"), "send reservation.walk_in without tables");
    expect(await state(venueId)).toEqual(before);
    expect((await ok<Booking>(writer, "reservation.walk_in", { venueId, partySize: 2 })).tables).toEqual(["t2"]);
    expect(await bookedAt(venueId)).toBe(2);
  });

  it("stops a walk-in when the tables free now are booked shortly", async () => {
    // 20:00 in Madrid, and both tables are booked at 21:00: the floor shows them free, and no visit fits.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-03-12T19:00:00Z"));
    try {
      const venueId = "err-soon";
      for (const table of ["t1", "t2"]) {
        await ok(writer, "reservation.create", booking(venueId, { date: "2027-03-12", time: "21:00", tables: [table], guestContact: `${table}@example.com` }));
      }
      const before = await state(venueId);
      expect(await freeTables(venueId)).toEqual(["t1", "t2"]);

      await refused(writer, "reservation.walk_in", { venueId, partySize: 2, tables: ["t1"] }, apiError(409, "slot_taken"), "send reservation.walk_in without tables");
      await refused(writer, "reservation.walk_in", { venueId, partySize: 2 }, apiError(409, "no_suitable_table"), "tell the person the guest cannot be seated now");
      expect(await state(venueId)).toEqual(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("grows a seated party whose table was deleted by naming a free one, not by offering another time", async () => {
    const venueId = "err-grow";
    const seated = await ok<Booking>(writer, "reservation.walk_in", { venueId, partySize: 2, tables: ["t1"] });
    await db.delete(tables).where(and(eq(tables.venueId, venueId), eq(tables.id, "t1")));
    const before = await state(venueId);
    const grown = { venueId, id: seated.id, partySize: 4, version: seated.version };

    await refused(writer, "reservation.modify", grown, apiError(409, "no_suitable_table"), "If the party is already seated, do not offer another time: take from venue.floor free tables");
    expect(await state(venueId)).toEqual(before);
    const free = await freeTables(venueId);
    expect(await ok<Booking>(writer, "reservation.modify", { ...grown, tables: free })).toMatchObject({ partySize: 4, tables: ["t2"] });
  });

  it.each([
    ["a named table with too few seats", { tables: ["t1"] }],
    ["a zone the venue does not have", { zone: "Azotea" }],
  ])("finds the venue takes the party after %s", async (_, asked) => {
    const venueId = "err-seats";
    const date = addDays(TODAY, "tables" in asked ? 7 : 8);
    const args = booking(venueId, { date, partySize: 4 });
    await refused(writer, "reservation.create", { ...args, ...asked }, apiError(400, "party_size_too_large"), UNNAMED_LIMIT);
    const { tables: floor } = await ok<{ tables: (Table & { seats: number })[] }>(writer, "venue.floor", { venueId, date });
    const fits = floor.find((t) => !t.occupied && t.seats >= 4)!.id;
    expect((await ok<Booking>(writer, "reservation.create", { ...args, tables: "tables" in asked ? [fits] : undefined })).tables).toEqual(["t2"]);
  });

  it.each([
    ["letting the engine pick", {}, DATE],
    ["naming a table of another zone", { tables: ["t2"] }, addDays(DATE, 1)],
  ])("grows the booking out of a zone too small for it, %s", async (_, asked, date) => {
    const venueId = "err-move";
    const made = await ok<Booking>(writer, "reservation.create", booking(venueId, { date, zone: "Terraza", guestContact: `${date}@example.com` }));
    const grown = { venueId, id: made.id, partySize: 4, version: made.version };
    const before = await bookedAt(venueId);

    const next = await refused(writer, "reservation.modify", grown, apiError(400, "party_size_too_large"), UNNAMED_LIMIT);
    expect(next).toContain('tables that add up to the party (with zone "" too if one is outside the zone of the booking), zone "" alone for any zone');
    await ok(writer, "venue.floor", { venueId, date });
    await ok(writer, "reservation.availability", { venueId, date, partySize: 4, reservationId: made.id, zone: "" });
    if ("tables" in asked) {
      const { failed, text } = await call(writer, "reservation.modify", { ...grown, ...asked });
      expect([failed, text.split("\n")[0]]).toEqual([true, apiError(400, "invalid_request")]);
    }
    const moved = await ok<Booking>(writer, "reservation.modify", { ...grown, ...asked, zone: "" });

    expect(moved).toMatchObject({ id: made.id, tables: ["t2"] });
    expect(await bookedAt(venueId)).toBe(before);
  });

  it("seats a waitlist guest whose zone is too small, once and off the list", async () => {
    const venueId = "err-queue";
    await ok(writer, "waitlist.add", { venueId, partySize: 4, zone: "Terraza", guestName: NAME, guestContact: CONTACT });
    const { entries } = await ok<{ entries: { id: string }[] }>(writer, "waitlist.list", { venueId });
    const id = entries[0]!.id;

    const next = await refused(writer, "waitlist.seat", { venueId, id }, apiError(400, "party_size_too_large"), UNNAMED_LIMIT);
    expect(next).toContain("with no zone, and with tables that add up to the party or none; if the guest was on the waitlist, then remove the entry with waitlist.cancel");
    await ok(writer, "venue.floor", { venueId });
    await ok(writer, "reservation.walk_in", { venueId, partySize: 4, guestName: NAME, guestContact: CONTACT });
    await ok(writer, "waitlist.cancel", { venueId, id });

    expect(await bookedAt(venueId)).toBe(1);
    expect((await state(venueId)).waiting).toEqual([`${id} cancelled`]);
  });

  it("seats a booking without tables at ones that hold the whole party", async () => {
    const venueId = "err-big";
    const blockers = [];
    for (const table of ["t1", "t2"]) {
      blockers.push(await ok<Booking>(writer, "reservation.create", booking(venueId, { date: YESTERDAY, tables: [table], guestContact: `${table}@example.com` })));
    }
    const unseated = await ok<Booking>(writer, "reservation.create", booking(venueId, { date: YESTERDAY, partySize: 4 }));
    for (const { id } of blockers) await ok(writer, "reservation.cancel", { venueId, id });

    await refused(writer, "reservation.status", { venueId, id: unseated.id, status: "seated" }, apiError(409, "table_required"), "free tables whose seats add up to the party");
    const { tables: floor } = await ok<{ tables: (Table & { seats: number })[] }>(writer, "venue.floor", { venueId });
    const fits = floor.filter((t) => !t.occupied && t.seats >= 4).map((t) => t.id);
    const { version } = await ok<Booking>(writer, "reservation.get", { venueId, id: unseated.id });
    await ok(writer, "reservation.modify", { venueId, id: unseated.id, tables: fits, version });
    expect((await ok<Booking>(writer, "reservation.status", { venueId, id: unseated.id, status: "seated" })).tables).toEqual(["t2"]);
  });

  it("seats a booking at another table while a party still sits at its own", async () => {
    const venueId = "err-sat";
    vi.useFakeTimers({ toFake: ["Date"] });
    // 18:00 in Madrid, and then 20:10, with the party ten minutes over its two hours.
    vi.setSystemTime(new Date("2027-03-12T17:00:00Z"));
    try {
      const sat = await ok<Booking>(writer, "reservation.walk_in", { venueId, partySize: 2, tables: ["t1"] });
      const next = await ok<Booking>(writer, "reservation.create", booking(venueId, { date: "2027-03-12", time: "20:00", tables: ["t1"] }));
      vi.setSystemTime(new Date("2027-03-12T19:10:00Z"));

      await refused(writer, "reservation.status", { venueId, id: next.id, status: "seated" }, apiError(409, "table_occupied"), "ask the person whether it has left");
      const { tables: floor } = await ok<{ tables: Table[] }>(writer, "venue.floor", { venueId });
      expect(floor.find((t) => t.id === "t1")).toMatchObject({ occupied: true, reservationId: sat.id, overdueMinutes: 10 });
      const { version } = await ok<Booking>(writer, "reservation.get", { venueId, id: next.id });
      await ok(writer, "reservation.modify", { venueId, id: next.id, tables: await freeTables(venueId), version });
      expect((await ok<Booking>(writer, "reservation.status", { venueId, id: next.id, status: "seated" })).tables).toEqual(["t2"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves a booking of another day to today before it seats it, and seats a guest who is here without a date", async () => {
    const venueId = "err-sat";
    vi.useFakeTimers({ toFake: ["Date"] });
    // A day no other case uses, at 20:00 in Madrid.
    vi.setSystemTime(new Date("2027-03-15T19:00:00Z"));
    try {
      const { id } = await ok<Booking>(writer, "reservation.create", booking(venueId, { date: "2027-03-16", time: "20:00", tables: ["t1"] }));
      await refused(writer, "reservation.status", { venueId, id, status: "seated" }, apiError(409, "not_today"), "ask the person whether to move it to now");
      await refused(writer, "reservation.walk_in", { venueId, partySize: 2, date: "2027-03-16", time: "20:00" }, apiError(409, "not_today"), "without date or time");
      await refused(writer, "reservation.walk_in", { venueId, partySize: 2, date: "2027-03-14", time: "20:00" }, apiError(409, "not_today"), "without date or time");
      const { version } = await ok<Booking>(writer, "reservation.get", { venueId, id });
      await ok(writer, "reservation.modify", { venueId, id, date: "2027-03-15", version });
      expect((await ok<Booking>(writer, "reservation.status", { venueId, id, status: "seated" })).tables).toEqual(["t1"]);
      expect((await ok<Booking>(writer, "reservation.walk_in", { venueId, partySize: 2 })).tables).toEqual(["t2"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not change a party size the venue does not take", async () => {
    const venueId = "err-party";
    for (const [partySize, code, instruction] of [
      [5, "party_size_too_large", UNNAMED_LIMIT],
      [1, "party_size_too_small", "reservation.availability with the same party size shows the times that do"],
    ] as const) {
      await refused(writer, "reservation.create", booking(venueId, { partySize }), apiError(400, code), instruction);
      expect(await freeSlot(venueId, DATE, partySize, "")).toBeUndefined();
    }
    expect(await bookedAt(venueId)).toBe(0);
  });

  it.each([
    ["outside_hours", DATE, "17:00"],
    ["lead_time_violation", addDays(TODAY, 1), "19:00"],
    ["beyond_booking_horizon", addDays(TODAY, 40), "19:00"],
    ["date_blocked", addDays(TODAY, 12), "19:00"],
  ])("asks why on %s, and books a nearest time only if there is one", async (code, date, time) => {
    const venueId = "err-rules";
    await db.update(venues).set({ leadTimeMinutes: code === "lead_time_violation" ? 4320 : 0 }).where(eq(venues.id, venueId));
    const before = await state(venueId);
    await refused(writer, "reservation.create", booking(venueId, { date, time }), apiError(400, code), "Ask reservation.availability_explain about that date, time and party size");
    const why = await ok<{ available: boolean; nearest: string[] }>(writer, "reservation.availability_explain", { venueId, date, time, partySize: 2 });
    expect(why.available).toBe(false);
    expect(await state(venueId)).toEqual(before);
    expect(why.nearest.length > 0).toBe(code === "outside_hours");
    if (why.nearest.length === 0) return;
    await ok(writer, "reservation.create", booking(venueId, { date, time: why.nearest[0] }));
    expect(await bookedAt(venueId)).toBe(before.bookings.length + 1);
  });

  it("tells the person about a guest at their limit, a blocked guest and a closed venue, and books nothing", async () => {
    await ok(writer, "reservation.create", booking("err-cap"));
    await refused(writer, "reservation.create", booking("err-cap", { time: "21:00" }), apiError(409, "guest_booking_limit"), "Read reservation.agenda for that night and tell the person.");
    const night = await ok<{ reservations: Booking[] }>(writer, "reservation.agenda", { venueId: "err-cap", night: DATE });
    expect(night.reservations).toHaveLength(1);

    const actor = crypto.randomUUID();
    await db.insert(user).values({ id: actor, name: "Staff", email: "staff@example.com", emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
    await addToBlocklist(db, blocklistKeys, "err-declined", actor, { contact: CONTACT }, null);
    await refused(writer, "reservation.create", booking("err-declined"), apiError(409, "booking_declined"), "Do not retry, and do not use another name or contact.");
    await refused(writer, "reservation.create", booking("err-closed"), apiError(409, "venue_not_accepting"), "Do not retry until they say it is on again.");
    expect(await bookedAt("err-declined")).toBe(0);
    expect(await bookedAt("err-closed")).toBe(0);
  });

  it("asks for the notice address and sends it in the same setConfig", async () => {
    const venueId = "err-notice";
    await refused(admin, "venue.setConfig", { venueId, enabled: true }, apiError(409, "notice_address_required"), "Ask the person for the notice address, to go as noticeAddress with the same change; do not make one up. Read venue.getConfig before you send it again.");
    expect((await ok<{ enabled: boolean }>(admin, "venue.getConfig", { venueId })).enabled).toBe(false);
    const config = await ok<{ enabled: boolean }>(admin, "venue.setConfig", { venueId, enabled: true, noticeAddress: "Calle Inventada 1" });
    expect(config.enabled).toBe(true);
  });

  it("starts the events again without a cursor when the cursor expired", async () => {
    const venueId = "err-events";
    await ok(writer, "reservation.create", booking(venueId));
    await db.update(venues).set({ eventsWatermark: 5 }).where(eq(venues.id, venueId));
    await refused(writer, "reservation.events", { venueId, cursor: `${venueId}:1` }, apiError(400, "expired_cursor"), "Call reservation.events again without cursor.");
    await ok(writer, "reservation.events", { venueId });
  });

  it("waits the time a 429 gives, and then the same call answers", async () => {
    const args = { venueId: "err-limited", date: DATE, partySize: 2 };
    let limited: Result | undefined;
    for (let i = 0; i < 40 && !limited; i++) {
      const result = await call(writer, "reservation.availability", args);
      if (result.failed) limited = result;
    }
    const seconds = Number(/\(retry after (\d+) s\)/.exec(limited!.text)![1]);
    expect(limited!.text).toBe(
      `API error 429: rate_limited (retryable) (retry after ${seconds} s)\nNext: Nothing was written. Wait ${seconds} seconds and then send the same call again.`,
    );
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    await ok(writer, "reservation.availability", args);
  });

  it("repeats a write the venue was too busy for, with its key, and books once", async () => {
    const venueId = "err-busy";
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    const args = booking(venueId, { idempotencyKey: "busy-key" });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await holder.query("begin");
      await holder.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`idempotency:${venueId}:busy-key`]);
      await refused(writer, "reservation.create", args, apiError(503, "venue_busy", " (retryable)"), "Wait a few seconds and then repeat the same call with the same idempotencyKey you sent.");
    } finally {
      await holder.end();
      log.mockRestore();
    }
    expect(await bookedAt(venueId)).toBe(0);
    await ok(writer, "reservation.create", args);
    await ok(writer, "reservation.create", args);
    expect(await bookedAt(venueId)).toBe(1);
  });

  it("repeats a write that failed inside the API with its key, and reads again after a failed read", async () => {
    const venueId = "err-busy";
    const before = await bookedAt(venueId);
    const args = booking(venueId, { date: addDays(TODAY, 9) });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await db.execute(sql`CREATE FUNCTION mcp_errors_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced'; END $$`);
    let text: string;
    try {
      await db.execute(sql`CREATE TRIGGER mcp_errors_fail BEFORE INSERT ON reservations FOR EACH ROW EXECUTE FUNCTION mcp_errors_fail()`);
      text = await refused(writer, "reservation.create", args, apiError(500, "transient", " (retryable)"), "Do not send it as a new call.");
    } finally {
      await db.execute(sql`DROP FUNCTION mcp_errors_fail() CASCADE`);
    }
    expect(await bookedAt(venueId)).toBe(before);
    await ok(writer, "reservation.create", { ...args, idempotencyKey: keyIn(text) });
    expect(await bookedAt(venueId)).toBe(before + 1);

    await db.execute(sql`ALTER TABLE waitlist RENAME TO waitlist_gone`);
    try {
      await refused(writer, "waitlist.list", { venueId }, apiError(500, "transient", " (retryable)"), "send the same call again");
    } finally {
      await db.execute(sql`ALTER TABLE waitlist_gone RENAME TO waitlist`);
      log.mockRestore();
    }
    await ok(writer, "waitlist.list", { venueId });
  });

  it("tells the person when a demo sandbox is full", async () => {
    const owner = crypto.randomUUID();
    await db.insert(user).values({ id: owner, name: "Owner", email: "owner@example.com", emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
    const { venueId } = await provisionSandbox(db, owner);
    const key = crypto.randomUUID();
    await addKey(db, key, "errors-demo", [venueId], "write");
    const demo = await connect(`http://127.0.0.1:${(proxy.address() as AddressInfo).port}`, key);
    const before = await state(venueId);
    const args = booking(venueId, { date: nightAhead(DEMO_TEMPLATE, 10), time: "21:00" });
    vi.stubEnv("DEMO_MODE", "1");
    vi.stubEnv("DEMO_MAX_RESERVATIONS", "1");
    try {
      await refused(demo, "reservation.create", args, apiError(409, "demo_limit_reached"), "this demo sandbox is full. Tell the person. Do not retry.");
    } finally {
      vi.unstubAllEnvs();
    }
    expect(await state(venueId)).toEqual(before);
  });
});

const made = async (venueId: string, date = DATE) => ({ venueId, id: (await ok<Booking>(writer, "reservation.create", booking(venueId, { date }))).id });
const queued = async (venueId: string) => ({
  venueId,
  id: (await ok<{ entries: { id: string }[] }>(writer, "waitlist.add", { venueId, partySize: 2, guestContact: CONTACT })).entries[0]!.id,
});

/** Each write with a key: what it needs first, and the bookings and queue that one run of it leaves. */
const WRITES: [string, (venueId: string) => Promise<Record<string, unknown>>, string[], string[]][] = [
  ["reservation.create", async (venueId) => booking(venueId), ["booked v1 2"], []],
  ["reservation.walk_in", async (venueId) => ({ venueId, partySize: 2, guestName: NAME, guestContact: CONTACT }), ["seated v1 2"], []],
  ["reservation.modify", async (venueId) => ({ ...(await made(venueId)), partySize: 1, version: 1 }), ["booked v2 1"], []],
  ["reservation.cancel", (venueId) => made(venueId), ["cancelled v2 2"], []],
  ["reservation.status", async (venueId) => ({ ...(await made(venueId, YESTERDAY)), status: "seated" }), ["seated v2 2"], []],
  ["waitlist.add", async (venueId) => ({ venueId, partySize: 2, guestName: NAME, guestContact: CONTACT }), [], ["waiting"]],
  ["waitlist.seat", queued, ["seated v1 2"], ["seated"]],
  ["waitlist.cancel", queued, [], ["cancelled"]],
];

const withoutIds = (rows: string[]) => rows.map((row) => row.slice(row.indexOf(" ") + 1));

const LOST = "No usable answer: unknown_outcome (retryable). The write may or may not have happened.";
const HTML = "<html><body>Bad gateway. upstream 10.0.0.1</body></html>";

/** Empties the venue the lost-write cases share, so each starts from its two free tables. */
async function emptied() {
  await db.execute(sql`DELETE FROM table_allocations WHERE venue_id = 'err-cut'`);
  await db.execute(sql`DELETE FROM waitlist WHERE venue_id = 'err-cut'`);
  await db.execute(sql`DELETE FROM events WHERE venue_id = 'err-cut'`);
  await db.execute(sql`DELETE FROM idempotency_keys WHERE venue_id = 'err-cut'`);
  await db.execute(sql`DELETE FROM reservations WHERE venue_id = 'err-cut'`);
  return "err-cut";
}

describe.each(WRITES)("%s with its answer lost (C143)", (tool, prepare, bookings, waiting) => {
  const faults: [string, Fault, boolean, string][] = [
    ["cut before the API gets it", { kind: "drop-before" }, false, LOST],
    ["cut after the API has done it", { kind: "drop-after" }, true, LOST],
    ["answered by something that is not JSON", { kind: "answer", forward: true, status: 502, body: HTML }, true, "No usable answer (HTTP 502): unknown_outcome (retryable). The write may or may not have happened."],
    ["answered with a code this server does not know", { kind: "answer", forward: true, status: 503, body: JSON.stringify({ code: "brand_new", retryable: true }) }, true, "API error 503: brand_new (retryable)"],
    ["answered unknown_outcome", { kind: "answer", forward: true, status: 503, body: JSON.stringify(errorBody("unknown_outcome")) }, true, apiError(503, "unknown_outcome", " (retryable)")],
    ["answered idempotency_in_flight", { kind: "answer", forward: true, status: 409, body: JSON.stringify(errorBody("idempotency_in_flight")) }, true, apiError(409, "idempotency_in_flight", " (retryable)")],
  ];

  it.each(faults)("%s: the Next repeats it with the key, and it is done once", async (_, met, done, head) => {
    const venueId = await emptied();
    const args = await prepare(venueId);
    const before = await state(venueId);

    inject(met);
    const next = await refused(writer, tool, args, head, "repeat the same call with idempotencyKey");
    const after = await state(venueId);
    if (done) expect(after).not.toEqual(before);
    else expect(after).toEqual(before);

    await ok(writer, tool, { ...args, idempotencyKey: keyIn(next) });
    const repeated = await state(venueId);
    if (done) expect(repeated).toEqual(after);
    expect([withoutIds(repeated.bookings), withoutIds(repeated.waiting)]).toEqual([bookings, waiting]);
    await ok(writer, tool, { ...args, idempotencyKey: keyIn(next) });
    expect(await state(venueId)).toEqual(repeated);
  });
});

describe("a lost call with no key (C143)", () => {
  it.each([
    ["before", { kind: "drop-before" } as Fault, false],
    ["after", { kind: "drop-after" } as Fault, true],
  ])("setConfig cut %s the API: the Next reads the config, and sends only a change the person wants", async (_, met, done) => {
    const venueId = "err-notice";
    await db.update(venues).set({ slotIntervalMinutes: 30 }).where(eq(venues.id, venueId));
    inject(met);
    await refused(admin, "venue.setConfig", { venueId, slotIntervalMinutes: 45 }, LOST, "Read venue.getConfig before you send it again.");
    const { slotIntervalMinutes } = await ok<{ slotIntervalMinutes: number }>(admin, "venue.getConfig", { venueId });
    expect(slotIntervalMinutes).toBe(done ? 45 : 30);
    // The person, told what it reads, still wants the change.
    if (!done) await ok(admin, "venue.setConfig", { venueId, slotIntervalMinutes: 45 });
  });

  it("setConfig done and then changed by a person: the read shows it, so nothing is sent over it", async () => {
    const venueId = "err-notice";
    await db.update(venues).set({ enabled: false, noticeAddress: "Calle Inventada 1" }).where(eq(venues.id, venueId));
    inject({ kind: "drop-after" });
    await refused(admin, "venue.setConfig", { venueId, enabled: true }, LOST, "someone may have changed it since: tell the person what it reads now");
    await db.update(venues).set({ enabled: false }).where(eq(venues.id, venueId));
    expect((await ok<{ enabled: boolean }>(admin, "venue.getConfig", { venueId })).enabled).toBe(false);
  });

  /** The guest ids the bookings of a venue still show, read as the Next says. */
  async function shownGuests(venueId: string) {
    const { reservations: rows } = await ok<{ reservations: { guest: { guestId: string | null } }[] }>(writer, "reservation.search", {
      venueId,
      dateStart: DATE,
      dateEnd: addDays(DATE, 1),
    });
    return rows.map((r) => r.guest.guestId);
  }

  it.each([
    ["before", { kind: "drop-before" } as Fault, true],
    ["after", { kind: "drop-after" } as Fault, false],
  ])("erasure by guest id cut %s the API: the Next reads, and sends it again only if the id still shows", async (_, met, stillThere) => {
    const venueId = await emptied();
    await ok(writer, "reservation.create", booking(venueId));
    const [guestId] = await shownGuests(venueId);
    inject(met);
    await refused(admin, "reservation.erasure", { venueId, guestId }, LOST, "Send the same call again only if you sent a guest record id and guest.guestId still shows it.");
    expect((await shownGuests(venueId)).includes(guestId!)).toBe(stillThere);
    if (stillThere) await ok(admin, "reservation.erasure", { venueId, guestId });
    expect((await shownGuests(venueId)).includes(guestId!)).toBe(false);
  });

  it.each([
    ["principal", { principal: "errors-writer" }],
    ["contact", { guestId: CONTACT }],
  ])("erasure by %s with its answer lost: the Next sends nothing again, so a later booking stays", async (_, who) => {
    const venueId = await emptied();
    await ok(writer, "reservation.create", booking(venueId));
    inject({ kind: "drop-after" });
    await refused(admin, "reservation.erasure", { venueId, ...who }, LOST, "Never with a principal or a contact: a second call also erases what was booked since.");
    await ok(writer, "reservation.create", booking(venueId, { time: "21:00" }));
    const names = async () =>
      (await db.select({ name: reservations.guestName }).from(reservations).where(eq(reservations.venueId, venueId))).map((r) => r.name).sort();
    expect(await names()).toEqual(["", NAME]);
    // Why it says never: the same call again takes the new booking too.
    await ok(admin, "reservation.erasure", { venueId, ...who });
    expect(await names()).toEqual(["", ""]);
  });

  it.each([
    ["cut before the API gets it", { kind: "drop-before" } as Fault, "No usable answer: transient (retryable)."],
    ["cut after the API has answered", { kind: "drop-after" } as Fault, "No usable answer: transient (retryable)."],
    ["answered by something that is not JSON", { kind: "answer", forward: false, status: 502, body: HTML } as Fault, "No usable answer (HTTP 502): transient (retryable)."],
  ])("a read %s: the Next sends it again", async (_, met, head) => {
    inject(met);
    await refused(writer, "reservation.agenda", { venueId: "err-main", date: DATE }, head, "Wait a few seconds and send the same call again.");
    await ok(writer, "reservation.agenda", { venueId: "err-main", date: DATE });
  });

  it("does not send a refusal it does not know again with other values", async () => {
    const venueId = "err-main";
    const before = await state(venueId);
    inject({ kind: "answer", forward: false, status: 409, body: JSON.stringify({ code: "brand_new", retryable: false }) });
    await refused(writer, "reservation.create", booking(venueId), apiError(409, "brand_new"), "Do not send the call again with other values. Read the current state");
    await ok(writer, "reservation.agenda", { venueId, date: DATE });
    expect(await state(venueId)).toEqual(before);
  });
});

// The API refuses a field, a type or a number of targets it does not understand, so what the tools send must fit.
describe("the two tools whose bodies the API reads strictly (C94)", () => {
  const erased = async (venueId: string, args: Record<string, unknown>) =>
    (await ok<{ erasedReservations: number }>(admin, "reservation.erasure", { venueId, ...args })).erasedReservations;

  it.each([
    ["no target", {}, "guestId missing"],
    ["two targets", { guestId: CONTACT, principal: "errors-writer" }, "guestId invalid, principal invalid"],
    ["an empty target beside another", { guestId: "", principal: "errors-writer" }, "guestId invalid"],
  ])("erasure with %s is refused, names the fields and erases nothing", async (_, who, fields) => {
    const venueId = await emptied();
    await ok(writer, "reservation.create", booking(venueId));
    const before = await state(venueId);
    const head = apiError(400, "invalid_request", ` (not retryable) (fields: ${fields})`);
    await refused(admin, "reservation.erasure", { venueId, ...who }, head, "Nothing was written. Correct the arguments.");
    expect(await state(venueId)).toEqual(before);
    expect(await erased(venueId, { principal: "errors-writer" })).toBe(1);
  });

  it("erasure with one target erases, by guest id, by contact and by principal", async () => {
    const venueId = await emptied();
    // An erased booking keeps its table, so each one takes another night.
    for (const [night, target] of ["guestId", "contact", "principal"].entries()) {
      const wanted = booking(venueId, { date: addDays(DATE, night), guestContact: `${target}@example.com` });
      const { id } = await ok<Booking>(writer, "reservation.create", wanted);
      const { guest } = await ok<{ guest: { guestId: string } }>(writer, "reservation.get", { venueId, id });
      const who = {
        guestId: { guestId: guest.guestId },
        contact: { guestId: `${target}@example.com` },
        principal: { principal: "errors-writer" },
      }[target]!;
      expect(await erased(venueId, who), target).toBe(1);
    }
  });

  it("the API takes every argument venue.setConfig lists, and a call with none", async () => {
    const venueId = "err-cut";
    const all = {
      enabled: true,
      noticeAddress: "Calle Inventada 1",
      notificationsEnabled: false,
      notificationsChoice: "off",
      resendApiKey: "re_invented",
      fromEmail: "mesa@example.com",
      slotIntervalMinutes: 15,
      leadTimeMinutes: 0,
      lastSeatingOffsetMinutes: 0,
      phoneCountry: null,
      overbookingCeiling: 0,
      maxAdvanceDays: null,
      maxActivePerGuestPerDay: null,
      blockedDates: [DATE, { from: addDays(DATE, 1), to: addDays(DATE, 2) }],
    };
    const { tools } = await admin.listTools();
    const listed = Object.keys(tools.find((t) => t.name === "venue.setConfig")!.inputSchema.properties!);
    expect(listed.sort()).toEqual(["venueId", ...Object.keys(all)].sort());
    await ok(admin, "venue.setConfig", { venueId, ...all });
    await ok(admin, "venue.setConfig", { venueId });
    expect(await ok(admin, "venue.getConfig", { venueId })).toMatchObject({ slotIntervalMinutes: 15, enabled: true });
  });
});

describe("what the errors say (C143)", () => {
  it("provoked every code that has a Next", () => {
    expect(Object.keys(NEXT).filter((code) => !provoked.has(code))).toEqual([]);
  });

  it("repeats no guest data, no API key and nothing a proxy wrote", () => {
    expect(errors.length).toBeGreaterThan(40);
    for (const text of errors) {
      for (const secret of [NAME, CONTACT, NOTE, writerKey, "upstream", "<html"]) expect(text).not.toContain(secret);
    }
  });
});
