// ADR-0028, section 9, and C91: what a `modified` event and a trace entry say about where a booking was.
import { sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DIETARY = "on";
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { pruneEvents } from "../src/lib/reservations";
import { addDays } from "../src/lib/time";
import { createWebhook, runWebhookDeliveries, type DeliveryDeps } from "../src/lib/webhooks";
import { saturdayAhead } from "./dates";

const VENUE = "history";
const WRITER = "history-writer";
const READER = "history-reader";
const ADMIN = "history-admin";
const SAT = saturdayAhead();
const SUN = addDays(SAT, 1);

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE TABLE webhook_endpoints, sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guests, guest_blocklist, grants, api_keys, services, tables, venue_online_booking, venues RESTART IDENTITY CASCADE`,
  );
  await db.insert(venues).values({ enabled: true, id: VENUE, name: "Casa Historia", timezone: "Europe/Madrid" });
  await db.insert(services).values([
    { venueId: VENUE, name: "lunch", openStart: "13:00", openEnd: "17:00" },
    { venueId: VENUE, name: "dinner", openStart: "19:00", openEnd: "23:30" },
  ]);
  await db.insert(tables).values([
    { id: "a", venueId: VENUE, name: "a", seats: 2 },
    { id: "b", venueId: VENUE, name: "b", seats: 2 },
    { id: "c", venueId: VENUE, name: "c", seats: 6 },
    { id: "t", venueId: VENUE, name: "t", seats: 2, zone: "terrace" },
  ]);
  await addKey(db, WRITER, "writer", [VENUE], "write");
  await addKey(db, READER, "reader", [VENUE], "read");
  await addKey(db, ADMIN, "admin", [VENUE], "admin");
});

async function post(path: string, body: unknown, key: string = crypto.randomUUID(), apikey = WRITER) {
  const res = await app.request(`/v1/venues/${VENUE}${path}`, {
    method: "POST",
    headers: { apikey, "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

const get = async (path: string) =>
  (await (await app.request(`/v1/venues/${VENUE}${path}`, { headers: { apikey: READER } })).json()) as any;

const feed = async () => (await get("/events")).events as any[];
const trace = async (id: string) => (await get(`/reservations/${id}/trace`)).entries as any[];

async function booked(extra: object = {}): Promise<any> {
  const res = await post("/reservations", { date: SAT, time: "20:00", partySize: 2, tables: ["a"], ...extra });
  expect(res.body).toMatchObject({ status: "booked" });
  return res.body;
}

async function modify(id: string, body: object, key?: string) {
  const { version } = await get(`/reservations/${id}`);
  const res = await post(`/reservations/${id}/modify`, { version, ...body }, key);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

const placement = (r: any) => ({
  date: r.date,
  time: r.time,
  service: r.service,
  partySize: r.partySize,
  zone: r.zone,
  tables: r.tables,
});

describe("C91 what changed", () => {
  it("names the changed fields on the event and keeps the old and new placement in the trace", async () => {
    const before = await booked();
    const moved = await modify(before.id, { date: SUN, time: "14:00", partySize: 4, tables: ["b", "a"] });
    expect(moved).toMatchObject({ service: "lunch", tables: ["a", "b"] });

    const events = await feed();
    expect(events.map((e) => e.type)).toEqual(["created", "modified"]);
    expect(events[0]).not.toHaveProperty("changed");
    expect(events[1].changed).toEqual(["date", "time", "service", "partySize", "tables"]);
    expect(events[1]).not.toHaveProperty("placement");

    const entries = await trace(before.id);
    expect(entries[0]).not.toHaveProperty("placement");
    expect(entries[1].placement).toEqual({ from: placement(before), to: placement(moved) });
  });

  it("names only the field a write changed, a zone or the tables alone included", async () => {
    const r = await booked();
    const later = await modify(r.id, { time: "20:30" });
    const retabled = await modify(r.id, { tables: ["b"] });
    const outside = await modify(r.id, { zone: "terrace" });
    await modify(r.id, { partySize: 2, date: SAT, time: "20:30", rating: 5 });

    expect((await feed()).map((e) => e.changed)).toEqual([undefined, ["time"], ["tables"], ["zone", "tables"], []]);
    const entries = await trace(r.id);
    expect(entries.map((e) => e.placement)).toEqual([
      undefined,
      { from: placement(r), to: placement(later) },
      { from: placement(later), to: placement(retabled) },
      { from: placement(retabled), to: placement(outside) },
      undefined,
    ]);
  });

  it("says nothing about a change of guest data, dietary included", async () => {
    const r = await booked({ guest: { name: "Eva Historia", contact: "eva@example.com" } });
    await modify(r.id, {
      guest: { consent: "granted" },
      rating: 3,
      commentary: "anniversary",
      reconfirmation: "confirmed",
      dietary: { allergens: ["eggs"], note: "severe", consented: true },
    });
    await modify(r.id, { dietary: null });

    const events = await feed();
    expect(events.map((e) => e.changed)).toEqual([undefined, [], []]);
    const entries = await trace(r.id);
    expect(entries.every((e) => !("placement" in e))).toBe(true);

    await modify(r.id, { time: "21:00", commentary: "birthday", dietary: { allergens: ["milk"], consented: true } });
    const stored = await db.execute<{ row: string }>(sql`select e::text as row from events e`);
    const seen = JSON.stringify([await feed(), await trace(r.id), stored.rows]);
    for (const value of ["Eva Historia", "eva@example.com", "anniversary", "birthday", "severe", "eggs", "milk", "dietary"]) {
      expect(seen).not.toContain(value);
    }
  });

  it("adds one history per write: none for a repeat, a refusal or a cancel", async () => {
    const r = await booked();
    const key = crypto.randomUUID();
    await post(`/reservations/${r.id}/modify`, { version: 1, time: "21:00" }, key);
    await post(`/reservations/${r.id}/modify`, { version: 1, time: "21:00" }, key);
    expect((await post(`/reservations/${r.id}/modify`, { version: 2, time: "03:00" })).body.code).toBe("outside_hours");
    await post(`/reservations/${r.id}/cancel`, {});

    const events = await feed();
    expect(events.map((e) => [e.type, e.changed])).toEqual([
      ["created", undefined],
      ["modified", ["time"]],
      ["cancelled", undefined],
    ]);
    expect((await trace(r.id)).map((e) => !!e.placement)).toEqual([false, true, false]);
  });

  it("carries changed, and no placement, in the webhook payload", async () => {
    const resolveHost = async () => [{ address: "93.184.215.14", family: 4 as const }];
    const bodies: any[] = [];
    const deps: DeliveryDeps = {
      allowInsecure: false,
      resolveHost,
      now: () => new Date(Date.now() + 60_000),
      fetch: async (request) => {
        bodies.push(JSON.parse(request.body));
        return { status: 200 };
      },
    };
    expect((await createWebhook(db, VENUE, "https://a.example/hook", { allowInsecure: false, resolveHost })).ok).toBe(true);
    const r = await booked();
    await modify(r.id, { time: "21:00" });
    await modify(r.id, { rating: 2 });
    await runWebhookDeliveries(db, deps);

    expect(bodies.map((b) => [b.type, b.changed])).toEqual([
      ["created", undefined],
      ["modified", ["time"]],
      ["modified", []],
    ]);
    expect(bodies.some((b) => "placement" in b)).toBe(false);
  });

  it("keeps the history through an erasure and drops it with its event at retention", async () => {
    const r = await booked({ guest: { name: "Eva Historia", contact: "eva@example.com" } });
    const moved = await modify(r.id, { time: "21:00" });
    const erased = await post("/erasure", { guestId: moved.guest.guestId }, undefined, ADMIN);
    expect(erased.body).toMatchObject({ erasedReservations: 1 });

    const history = { from: placement(r), to: placement(moved) };
    expect((await trace(r.id)).map((e) => e.placement)).toEqual([undefined, history, undefined]);
    expect((await feed()).map((e) => e.changed)).toEqual([undefined, ["time"], undefined]);

    await pruneEvents(db, VENUE, new Date(Date.now() + 60_000));
    expect(await trace(r.id)).toEqual([]);
    expect(await feed()).toEqual([]);
  });

  it("keeps another venue's trace closed", async () => {
    const r = await booked();
    await modify(r.id, { time: "21:00" });
    await db.insert(venues).values({ enabled: true, id: "elsewhere", timezone: "Europe/Madrid" });
    await addKey(db, "elsewhere-key", "elsewhere", ["elsewhere"], "admin");
    const res = await app.request(`/v1/venues/elsewhere/reservations/${r.id}/trace`, {
      headers: { apikey: "elsewhere-key" },
    });
    expect(res.status).toBe(404);
  });
});
