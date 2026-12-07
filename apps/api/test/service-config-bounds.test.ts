import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { generateSlots, gridMinutes, normalizeMinute, serviceWindow, toMinutes } from "../src/lib/time";

// 2027-01-15 is a Friday, well ahead of the clock below.
const DAY = "2027-01-15";
const NOW = new Date("2027-01-10T12:00:00Z");
// A read that loops without end never answers: each test has a short limit.
const QUICK = 5000;

let counter = 0;

async function seedVenue(id: string, svc: Record<string, unknown>[], slotIntervalMinutes = 15) {
  await db.insert(venues).values({ enabled: true, id, timezone: "Europe/Madrid", name: `Venue ${id}`, slotIntervalMinutes });
  if (svc.length > 0) {
    await db.insert(services).values(svc.map((s) => ({ venueId: id, ...s })) as (typeof services.$inferInsert)[]);
  }
  await db.insert(tables).values({ id: "1", venueId: id, name: "T1", seats: 4 });
  await addKey(db, `admin-${id}`, "owner", [id], "admin");
}

function call(venue: string, path: string, init: { method?: string; body?: unknown } = {}) {
  return app.request(`/v1/venues/${venue}${path}`, {
    method: init.method ?? "GET",
    headers: { apikey: `admin-${venue}`, "content-type": "application/json", "Idempotency-Key": `sb-${++counter}` },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

async function storedServices(venueId: string) {
  return db.select().from(services).where(eq(services.venueId, venueId)).orderBy(services.name);
}

async function storedInterval(venueId: string) {
  return (await db.select().from(venues).where(eq(venues.id, venueId)))[0].slotIntervalMinutes;
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
});

afterEach(() => {
  vi.useRealTimers();
});

function setClock() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
}

describe("time helpers on values that are not a time", () => {
  it("reads only HH:MM", () => {
    expect(toMinutes("19:30")).toBe(19 * 60 + 30);
    expect(toMinutes("24:00")).toBe(24 * 60);
    for (const bad of ["Infinity:00", "9:00", "24:01", "25:00", "12:60", "1e3:00", "", "noon"]) {
      expect(toMinutes(bad), bad).toBeNaN();
    }
  });

  it("gives an empty window, and so no slots, for a time it cannot read", () => {
    expect(serviceWindow("Infinity:00", "23:00")).toEqual({ start: 0, end: 0 });
    expect(serviceWindow("13:00", "Infinity:00")).toEqual({ start: 0, end: 0 });
    expect(generateSlots("Infinity:00", "23:00", 15)).toEqual([]);
    expect(serviceWindow("20:00", "01:00")).toEqual({ start: 20 * 60, end: 25 * 60 });
  });

  it("normalizes a minute without looping", () => {
    expect(normalizeMinute(60, 20 * 60)).toBe(25 * 60);
    expect(normalizeMinute(21 * 60, 20 * 60)).toBe(21 * 60);
    expect(normalizeMinute(-3000, 0)).toBe(-3000 + 3 * 24 * 60);
    expect(normalizeMinute(720, Infinity)).toBe(720);
    expect(normalizeMinute(720, Number.NaN)).toBe(720);
  });

  it("builds no grid for a step that is not a positive integer, and caps every grid", () => {
    for (const step of [0, -15, 0.5, Number.NaN, Infinity]) expect(gridMinutes(0, 60, step), String(step)).toEqual([]);
    expect(gridMinutes(0, Infinity, 15)).toEqual([]);
    expect(gridMinutes(0, 60, 15)).toEqual([0, 15, 30, 45]);
    expect(gridMinutes(0, 24 * 60, 1)).toHaveLength(24 * 60);
    expect(gridMinutes(-1e9, 1e9, 1)).toHaveLength(24 * 60);
  });
});

describe("a service time and the slot interval are bounded on write (C8)", () => {
  it("refuses a service time that is not HH:MM from 00:00 to 23:59 and stores nothing", async () => {
    await seedVenue("sb-times", [{ name: "lunch", openStart: "13:00", openEnd: "16:30" }]);
    const before = await storedServices("sb-times");
    for (const [openStart, openEnd] of [
      ["Infinity:00", "23:00"],
      ["19:00", "Infinity:00"],
      ["24:00", "23:00"],
      ["19:00", "24:00"],
      ["9:00", "12:00"],
      ["19:00:00", "23:00"],
      ["19:60", "23:00"],
      ["", "23:00"],
      [1900, "23:00"],
      [null, "23:00"],
    ]) {
      for (const name of ["lunch", "dinner"]) {
        const res = await call("sb-times", "/services", { method: "POST", body: { name, openStart, openEnd } });
        expect(res.status, `${name} ${openStart}-${openEnd}`).toBe(400);
        expect(((await res.json()) as { code: string }).code).toBe("invalid_request");
      }
    }
    expect(await storedServices("sb-times")).toEqual(before);

    const ok = await call("sb-times", "/services", { method: "POST", body: { name: "late", openStart: "23:59", openEnd: "00:00" } });
    expect(ok.status).toBe(200);
  });

  it("refuses a slot interval outside 5 to 240 and saves none of the fields", async () => {
    await seedVenue("sb-interval", [], 30);
    for (const slotIntervalMinutes of [0, -15, 4, 241, 7.5, null, "15", true]) {
      const res = await call("sb-interval", "/config", {
        method: "PUT",
        body: { slotIntervalMinutes, overbookingCeiling: 3 },
      });
      expect(res.status, String(slotIntervalMinutes)).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe("invalid_request");
    }
    const row = (await db.select().from(venues).where(eq(venues.id, "sb-interval")))[0];
    expect(row.slotIntervalMinutes).toBe(30);
    expect(row.overbookingCeiling).toBe(0);

    for (const slotIntervalMinutes of [5, 240]) {
      const res = await call("sb-interval", "/config", { method: "PUT", body: { slotIntervalMinutes } });
      expect(res.status).toBe(200);
      expect(await storedInterval("sb-interval")).toBe(slotIntervalMinutes);
    }
    const kept = await call("sb-interval", "/config", { method: "PUT", body: { overbookingCeiling: 1 } });
    expect(kept.status).toBe(200);
    expect(await storedInterval("sb-interval")).toBe(240);
  });
});

describe("a bad value already stored makes the reads answer (C8)", () => {
  it(
    "answers availability, the explanation and pacing over a service time that is not HH:MM",
    async () => {
      setClock();
      await seedVenue("sb-stored-time", [
        { name: "lunch", openStart: "13:00", openEnd: "16:30" },
        { name: "broken", openStart: "Infinity:00", openEnd: "23:00" },
        { name: "broken-end", openStart: "20:00", openEnd: "Infinity:00" },
      ]);

      const availability = await call("sb-stored-time", `/availability?date=${DAY}&partySize=2`);
      expect(availability.status).toBe(200);
      const slots = ((await availability.json()) as { availability: Record<string, unknown[]> }).availability;
      expect(slots.lunch.length).toBeGreaterThan(0);
      expect(slots.broken ?? []).toEqual([]);
      expect(slots["broken-end"] ?? []).toEqual([]);

      const explain = await call("sb-stored-time", `/availability/explain?date=${DAY}&time=12:00&partySize=2`);
      expect(explain.status).toBe(200);
      const body = (await explain.json()) as { available: boolean; reasons: { code: string }[] };
      expect(body.available).toBe(false);
      expect(body.reasons.map((r) => r.code)).toContain("outside_hours");

      const pacing = await call("sb-stored-time", `/pacing?date=${DAY}`);
      expect(pacing.status).toBe(200);
      const grids = ((await pacing.json()) as { pacing: { service: string; slots: unknown[] }[] }).pacing;
      const byName = Object.fromEntries(grids.map((g) => [g.service, g.slots.length]));
      expect(byName.lunch).toBeGreaterThan(0);
      expect(byName.broken ?? 0).toBe(0);
      expect(byName["broken-end"] ?? 0).toBe(0);
    },
    QUICK,
  );

  it(
    "answers availability, the explanation and pacing over a slot interval of 0",
    async () => {
      setClock();
      await seedVenue("sb-stored-zero", [{ name: "dinner", openStart: "20:00", openEnd: "23:00" }], 0);

      const availability = await call("sb-stored-zero", `/availability?date=${DAY}&partySize=2`);
      expect(availability.status).toBe(200);
      const slots = ((await availability.json()) as { availability: Record<string, unknown[]> }).availability;
      expect(slots.dinner ?? []).toEqual([]);

      const explain = await call("sb-stored-zero", `/availability/explain?date=${DAY}&time=20:30&partySize=2`);
      expect(explain.status).toBe(200);
      const body = (await explain.json()) as {
        available: boolean;
        reasons: { code: string; details: { rule?: string; previous?: string; next?: string | null } }[];
      };
      expect(body.available).toBe(false);
      const grid = body.reasons.find((r) => r.details.rule === "slot_grid");
      expect(grid?.details).toMatchObject({ previous: "20:00", next: null });

      const pacing = await call("sb-stored-zero", `/pacing?date=${DAY}`);
      expect(pacing.status).toBe(200);
      const grids = ((await pacing.json()) as { pacing: { slots: unknown[] }[] }).pacing;
      expect(grids.flatMap((g) => g.slots)).toEqual([]);

      const create = await call("sb-stored-zero", "/reservations", {
        method: "POST",
        body: { date: DAY, time: "20:30", partySize: 2 },
      });
      expect(((await create.json()) as { code: string }).code).toBe("outside_hours");
    },
    QUICK,
  );
});
