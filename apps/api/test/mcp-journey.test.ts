import type { AddressInfo } from "node:net";
import path from "node:path";
import { serve, type ServerType } from "@hono/node-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { and, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const mail = vi.hoisted(() => [] as unknown[]);

vi.mock("../src/lib/mailer", async (original) => ({
  ...(await original<typeof import("../src/lib/mailer")>()),
  sendEmail: async (...message: unknown[]) => {
    mail.push(message);
  },
}));

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { reservations, services, tableAllocations, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { addDays, localDateTime } from "../src/lib/time";

const TIMEZONE = "Europe/Madrid";
const VENUE = "journey";
const UNGRANTED = "journey-ungranted";
const CLOSED = "journey-closed";
const MOVES = "journey-moves";

const TODAY = localDateTime(new Date(), TIMEZONE).date;
const JOURNEY_DATE = addDays(TODAY, 7);
const READ_KEY_DATE = addDays(TODAY, 8);
const NAMED_RACE_DATE = addDays(TODAY, 9);
const LAST_TABLE_DATE = addDays(TODAY, 10);
const MOVE_DATE = addDays(TODAY, 14);
const FULL_DATE = addDays(TODAY, 15);
const RACE_DATE = addDays(TODAY, 16);
const REFUSED_DATE = addDays(TODAY, 17);
const ONE_ZONE_DATE = addDays(TODAY, 18);

type Reservation = { id: string; status: string; version: number; date: string; time: string; tables: string[] };
type Slot = { date: string; time: string; available: boolean };
type Venue = { id: string; name: string; timezone: string; enabled: boolean; role: string };

let api: ServerType;
let writer: Client;
let reader: Client;
let closedWriter: Client;
let mover: Client;
let colleague: Client;

async function seedVenue(id: string, enabled: boolean) {
  await db.insert(venues).values({ id, name: `Casa ${id}`, timezone: TIMEZONE, enabled });
  await db.insert(services).values({ venueId: id, name: "dinner", openStart: "19:00", openEnd: "23:00" });
  await db.insert(tables).values([
    { id: "t1", venueId: id, name: "T1", seats: 2 },
    { id: "t2", venueId: id, name: "T2", seats: 2 },
  ]);
}

async function connect(baseUrl: string, apiKey: string) {
  const client = new Client({ name: "journey", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: "node_modules/.bin/tsx",
      args: ["src/index.ts"],
      cwd: path.resolve(import.meta.dirname, "../../mcp"),
      env: { OPENCOVERS_BASE_URL: baseUrl, OPENCOVERS_API_KEY: apiKey },
    }),
  );
  return client;
}

async function call(agent: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await agent.callTool({ name, arguments: args });
  const [content] = result.content as { text: string }[];
  return { failed: result.isError === true, text: content.text };
}

async function answer<T>(agent: Client, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { failed, text } = await call(agent, name, args);
  if (failed) throw new Error(`${name} failed: ${text}`);
  return JSON.parse(text) as T;
}

async function refusal(agent: Client, name: string, args: Record<string, unknown>) {
  const { failed, text } = await call(agent, name, args);
  expect(failed, `${name} answered: ${text}`).toBe(true);
  return text;
}

/** The first line of a tool error. Its `Next:` line is checked in mcp-errors.test.ts. */
const headline = (text: string) => text.split("\n")[0];

async function onlyVenue(agent: Client) {
  const listed = await answer<{ venues: Venue[] }>(agent, "venue.list");
  expect(listed.venues).toHaveLength(1);
  return listed.venues[0];
}

async function slots(venueId: string, date: string, partySize: number) {
  const body = await answer<{ availability: Record<string, Slot[]> }>(writer, "reservation.availability", {
    venueId,
    date,
    partySize,
  });
  return Object.values(body.availability).flat();
}

async function isOffered(venueId: string, slot: Slot, partySize: number) {
  return (await slots(venueId, JOURNEY_DATE, partySize)).some(
    (s) => s.available && s.date === slot.date && s.time === slot.time,
  );
}

async function reservationsOn(venueId: string, date: string) {
  const { reservations } = await answer<{ reservations: Reservation[] }>(writer, "reservation.search", {
    venueId,
    dateStart: date,
    dateEnd: addDays(date, 1),
  });
  return reservations;
}

async function eventsOf(venueId: string, reservationId: string, agent = writer) {
  const { events } = await answer<{ events: { type: string; reservationId: string; version: number }[] }>(
    agent,
    "reservation.events",
    { venueId },
  );
  return events.filter((e) => e.reservationId === reservationId).map(({ type, version }) => ({ type, version }));
}

async function simultaneousCreates(args: Record<string, unknown>) {
  const results = await Promise.all(
    [1, 2].map(() => call(writer, "reservation.create", { ...args, idempotencyKey: crypto.randomUUID() })),
  );
  const won = results.filter((r) => !r.failed).map((r) => JSON.parse(r.text) as Reservation);
  const lost = results.filter((r) => r.failed).map((r) => r.text);
  return { won, lost };
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
  await seedVenue(VENUE, true);
  await seedVenue(UNGRANTED, true);
  await seedVenue(CLOSED, false);
  const writeKey = crypto.randomUUID();
  const readKey = crypto.randomUUID();
  const closedKey = crypto.randomUUID();
  await addKey(db, writeKey, "journey-writer", [VENUE], "write");
  await addKey(db, readKey, "journey-reader", [VENUE], "read");
  await addKey(db, closedKey, "journey-closed-writer", [CLOSED], "write");

  await db.insert(venues).values({
    id: MOVES,
    name: `Casa ${MOVES}`,
    timezone: TIMEZONE,
    enabled: true,
    notificationsEnabled: true,
    resendApiKey: "re_test",
    fromEmail: "venue@example.invalid",
  });
  await db.insert(services).values({ venueId: MOVES, name: "dinner", openStart: "19:00", openEnd: "23:00" });
  await db.insert(tables).values([
    { id: "m1", venueId: MOVES, name: "M1", seats: 2, zone: "Sala" },
    { id: "m2", venueId: MOVES, name: "M2", seats: 2, zone: "Sala" },
    { id: "m3", venueId: MOVES, name: "M3", seats: 2, zone: "Terraza" },
  ]);
  const moverKey = crypto.randomUUID();
  const colleagueKey = crypto.randomUUID();
  await addKey(db, moverKey, "journey-mover", [MOVES], "write");
  await addKey(db, colleagueKey, "journey-colleague", [MOVES], "write");

  const port = await new Promise<number>((resolve) => {
    api = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info: AddressInfo) => resolve(info.port));
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  [writer, reader, closedWriter, mover, colleague] = await Promise.all(
    [writeKey, readKey, closedKey, moverKey, colleagueKey].map((key) => connect(baseUrl, key)),
  );
});

afterAll(async () => {
  await Promise.all([writer, reader, closedWriter, mover, colleague].map((client) => client?.close()));
  api?.close();
});

describe("an agent completes a booking through MCP", () => {
  it("finds the venue, books, retries, reads back and cancels", async () => {
    const venue = await onlyVenue(writer);
    expect(venue).toEqual({ id: VENUE, name: `Casa ${VENUE}`, timezone: TIMEZONE, enabled: true, role: "write" });
    const venueId = venue.id;

    const slot = (await slots(venueId, JOURNEY_DATE, 2)).find((s) => s.available)!;
    expect(slot).toBeDefined();
    // A party of 4 needs both tables, so it shows whether the booking below holds one.
    expect(await isOffered(venueId, slot, 4)).toBe(true);

    const explanation = await answer<{ available: boolean; reasons: { code: string }[]; nearest: string[] }>(
      writer,
      "reservation.availability_explain",
      { venueId, date: JOURNEY_DATE, time: "17:00", partySize: 2 },
    );
    expect(explanation.available).toBe(false);
    expect(explanation.reasons.map((r) => r.code)).toEqual(["outside_hours"]);
    expect(explanation.nearest).toEqual(["19:00", "19:15", "19:30"]);

    const create = {
      venueId,
      date: slot.date,
      time: slot.time,
      partySize: 2,
      guestName: "Invented Guest",
      idempotencyKey: crypto.randomUUID(),
    };
    const reservation = await answer<Reservation>(writer, "reservation.create", create);
    expect(reservation).toMatchObject({ status: "booked", version: 1, date: slot.date, time: slot.time });
    expect(await isOffered(venueId, slot, 4)).toBe(false);

    const retried = await answer<Reservation>(writer, "reservation.create", create);
    expect(retried).toEqual(reservation);
    expect((await reservationsOn(venueId, slot.date)).map((r) => r.id)).toEqual([reservation.id]);

    expect(await answer<Reservation>(writer, "reservation.get", { venueId, id: reservation.id })).toEqual(reservation);

    expect(await eventsOf(venueId, reservation.id)).toEqual([{ type: "created", version: 1 }]);

    const cancel = { venueId, id: reservation.id, idempotencyKey: crypto.randomUUID() };
    const cancelled = await answer<Reservation>(writer, "reservation.cancel", cancel);
    expect(cancelled).toMatchObject({ id: reservation.id, status: "cancelled", version: 2 });
    expect(await answer<Reservation>(writer, "reservation.cancel", cancel)).toEqual(cancelled);
    expect(await eventsOf(venueId, reservation.id)).toEqual([
      { type: "created", version: 1 },
      { type: "cancelled", version: 2 },
    ]);

    expect(await isOffered(venueId, slot, 2)).toBe(true);
    expect(await isOffered(venueId, slot, 4)).toBe(true);
  });
});

describe("what an agent is refused through MCP", () => {
  it("does not let a read key create", async () => {
    const { id: venueId, role } = await onlyVenue(reader);
    expect(role).toBe("read");
    const error = await refusal(reader, "reservation.create", {
      venueId,
      date: READ_KEY_DATE,
      time: "20:00",
      partySize: 2,
    });
    expect(headline(error)).toBe("API error 403: forbidden (not retryable)");
    expect(await reservationsOn(venueId, READ_KEY_DATE)).toEqual([]);
  });

  it("does not find a venue the key is not granted", async () => {
    const error = await refusal(writer, "reservation.create", {
      venueId: UNGRANTED,
      date: JOURNEY_DATE,
      time: "20:00",
      partySize: 2,
    });
    expect(headline(error)).toBe("API error 404: venue_not_found (not retryable)");
  });

  it("books a table named by two simultaneous creates once", async () => {
    const { id: venueId } = await onlyVenue(writer);
    const { won, lost } = await simultaneousCreates({
      venueId,
      date: NAMED_RACE_DATE,
      time: "20:00",
      partySize: 2,
      tables: ["t1"],
    });
    expect(lost.map(headline)).toEqual(["API error 409: slot_taken (not retryable)"]);
    expect(won).toHaveLength(1);
    expect((await reservationsOn(venueId, NAMED_RACE_DATE)).map((r) => r.id)).toEqual([won[0].id]);
  });

  it("gives the last free table to one of two simultaneous creates", async () => {
    const { id: venueId } = await onlyVenue(writer);
    const at = { venueId, date: LAST_TABLE_DATE, time: "20:00", partySize: 2 };
    const first = await answer<Reservation>(writer, "reservation.create", { ...at, tables: ["t1"] });
    const { won, lost } = await simultaneousCreates(at);
    expect(lost.map(headline)).toEqual(["API error 409: no_suitable_table (not retryable)"]);
    expect(won.map((r) => r.tables)).toEqual([["t2"]]);
    expect((await reservationsOn(venueId, LAST_TABLE_DATE)).map((r) => r.id).sort()).toEqual([first.id, won[0].id].sort());
  });

  it("does not book at a venue that is not accepting bookings", async () => {
    const venue = await onlyVenue(closedWriter);
    expect(venue).toMatchObject({ id: CLOSED, enabled: false });
    const error = await refusal(closedWriter, "reservation.create", {
      venueId: venue.id,
      date: JOURNEY_DATE,
      time: "20:00",
      partySize: 2,
    });
    expect(headline(error)).toBe("API error 409: venue_not_accepting (not retryable)");
  });
});

describe("the allocations the journey left", () => {
  it("never hold a table twice at once", async () => {
    const other = alias(tableAllocations, "other");
    const overlaps = await db
      .select({ first: tableAllocations.reservationId, second: other.reservationId })
      .from(tableAllocations)
      .innerJoin(
        other,
        and(
          eq(other.venueId, tableAllocations.venueId),
          eq(other.tableId, tableAllocations.tableId),
          eq(other.active, true),
          sql`${tableAllocations.reservationId} < ${other.reservationId}`,
          sql`${tableAllocations.startsAt} < ${other.endsAt}`,
          sql`${other.startsAt} < ${tableAllocations.endsAt}`,
        ),
      )
      .where(eq(tableAllocations.active, true));
    expect(overlaps).toEqual([]);
    expect(await db.select().from(tableAllocations).where(eq(tableAllocations.active, true))).toHaveLength(3);
  });
});

/** The modify route sends after it answers, so a count is read only once nothing more can arrive. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 200));

const CHANGED_ELSEWHERE =
  "API error 409: reservation_changed (not retryable)\nNext: this call wrote nothing. Read the reservation again with reservation.get. If it already shows your change, stop. If someone else changed what you were changing, ask the person before you send yours. Otherwise send the change with the new version.";

describe("an agent moves a booking through MCP (C141)", () => {
  type Booking = Reservation & { zone: string; commentary: string };

  async function book(date: string, time: string, extra: Record<string, unknown> = {}) {
    const booked = await answer<Booking>(mover, "reservation.create", { venueId: MOVES, date, time, partySize: 2, ...extra });
    await settled();
    return booked;
  }
  const read = (id: string) => answer<Booking>(mover, "reservation.get", { venueId: MOVES, id });
  async function move(id: string, change: Record<string, unknown>) {
    mail.length = 0;
    const moved = await answer<Booking>(mover, "reservation.modify", { venueId: MOVES, id, ...change });
    await settled();
    return { moved, emails: mail.length };
  }
  async function refusedMove(id: string, change: Record<string, unknown>) {
    const before = await read(id);
    mail.length = 0;
    const text = await refusal(mover, "reservation.modify", { venueId: MOVES, id, ...change });
    await settled();
    expect(await read(id)).toEqual(before);
    expect(mail).toEqual([]);
    return text;
  }

  it("moves it to another date, time and zone, keeps the id and adds one to the version", async () => {
    const booking = await book(MOVE_DATE, "20:00", { guestName: "Invented Mover", guestContact: "mover@example.com" });
    const ask = { venueId: MOVES, date: MOVE_DATE, partySize: 2, reservationId: booking.id };
    const offered = await answer<{ availability: Record<string, Slot[]> }>(mover, "reservation.availability", ask);
    expect(Object.values(offered.availability).flat()).toContainEqual(expect.objectContaining({ time: "20:00", available: true }));

    const change = { time: "21:00", version: booking.version, idempotencyKey: "journey-move-time" };
    const later = await move(booking.id, change);
    expect(later.moved).toMatchObject({ id: booking.id, date: MOVE_DATE, time: "21:00", version: booking.version + 1 });
    expect(later.emails).toBe(1);

    const retried = await move(booking.id, change);
    expect(retried).toEqual({ moved: later.moved, emails: 0 });
    // Without the key the server cannot tell a retry from a second move, so the old version refuses it.
    expect(await refusedMove(booking.id, { time: "21:00", version: booking.version })).toBe(CHANGED_ELSEWHERE);

    const quiet = await move(booking.id, { date: FULL_DATE, notifyGuest: false, version: later.moved.version });
    expect(quiet.moved).toMatchObject({ id: booking.id, date: FULL_DATE, time: "21:00", version: later.moved.version + 1 });
    expect(quiet.emails).toBe(0);

    const outside = await move(booking.id, { zone: "Terraza", version: quiet.moved.version });
    expect(outside.moved).toMatchObject({ id: booking.id, zone: "Terraza", tables: ["m3"], version: quiet.moved.version + 1 });
    expect((await eventsOf(MOVES, booking.id, mover)).map((e) => e.type)).toEqual(["created", "modified", "modified", "modified"]);
  });

  it("does not overwrite what another person changed, and says how to go on", async () => {
    const booking = await book(RACE_DATE, "20:00");
    await answer(colleague, "reservation.modify", {
      venueId: MOVES,
      id: booking.id,
      commentary: "Anniversary",
      version: booking.version,
    });

    expect(await refusedMove(booking.id, { time: "21:00", version: booking.version })).toBe(CHANGED_ELSEWHERE);
    expect(await refusedMove(booking.id, { zone: "Terraza", version: booking.version })).toBe(CHANGED_ELSEWHERE);
    expect(await refusedMove(booking.id, { commentary: "", version: booking.version })).toBe(CHANGED_ELSEWHERE);
    expect(await refusedMove(booking.id, { time: "21:00" })).toContain("version is required with time");

    const current = await read(booking.id);
    const { moved } = await move(booking.id, { time: "21:00", version: current.version });
    expect(moved).toMatchObject({ id: booking.id, time: "21:00", commentary: "Anniversary", version: current.version + 1 });
  });

  it("refuses a taken table, a closed hour, a full zone and a cancelled booking, and changes nothing", async () => {
    const date = REFUSED_DATE;
    const booking = await book(date, "19:00", { tables: ["m1"] });
    const taken = await book(date, "22:00", { tables: ["m1"] });
    await book(date, "22:00", { tables: ["m3"] });
    const version = booking.version;

    expect(headline(await refusedMove(booking.id, { time: "22:00", tables: ["m1"], version }))).toBe("API error 409: slot_taken (not retryable)");
    expect(headline(await refusedMove(booking.id, { time: "22:00", zone: "Terraza", version }))).toBe(
      "API error 409: no_suitable_table (not retryable)",
    );
    expect(headline(await refusedMove(booking.id, { time: "17:00", version }))).toBe("API error 400: outside_hours (not retryable)");

    await answer(mover, "reservation.cancel", { venueId: MOVES, id: taken.id });
    expect(headline(await refusedMove(taken.id, { time: "20:00", version: taken.version + 1 }))).toBe(
      "API error 409: invalid_transition (not retryable)",
    );
  });

  it("offers and gives a party of 4 two tables of one zone, never one of each (C127)", async () => {
    const offered = async (args: object = {}) => {
      const { availability } = await answer<{ availability: Record<string, Slot[]> }>(mover, "reservation.availability", {
        venueId: MOVES,
        date: ONE_ZONE_DATE,
        partySize: 4,
        ...args,
      });
      return Object.values(availability).flat().find((s) => s.time === "20:00")!.available;
    };
    const create = { venueId: MOVES, date: ONE_ZONE_DATE, time: "20:00", partySize: 4 };
    expect(await offered()).toBe(true);
    const together = await answer<Reservation>(mover, "reservation.create", { ...create, idempotencyKey: crypto.randomUUID() });
    expect(together.tables.sort()).toEqual(["m1", "m2"]);
    await answer(mover, "reservation.cancel", { venueId: MOVES, id: together.id });

    await book(ONE_ZONE_DATE, "20:00", { tables: ["m1"] });
    expect(await offered()).toBe(false);
    expect(headline(await refusal(mover, "reservation.create", { ...create, idempotencyKey: crypto.randomUUID() }))).toBe(
      "API error 409: no_suitable_table (not retryable)",
    );
    const other = await book(ONE_ZONE_DATE, "22:00", { partySize: 4 });
    expect(await offered({ reservationId: other.id })).toBe(false);
    expect(headline(await refusedMove(other.id, { time: "20:00", version: other.version }))).toBe(
      "API error 409: no_suitable_table (not retryable)",
    );
  });

  it("keeps the wall-clock time when the move crosses a clock change", async () => {
    const booking = await book("2027-03-27", "20:00");
    const startsAt = async () =>
      (await db.select().from(reservations).where(eq(reservations.id, booking.id)))[0].startsAt.toISOString();
    expect(await startsAt()).toBe("2027-03-27T19:00:00.000Z");

    const { moved } = await move(booking.id, { date: "2027-03-28", version: booking.version });
    expect(moved).toMatchObject({ date: "2027-03-28", time: "20:00" });
    expect(await startsAt()).toBe("2027-03-28T18:00:00.000Z");
  });
});
