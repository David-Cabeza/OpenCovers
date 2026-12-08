import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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

const CLOCK = `'^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$'`;
// The checks of migration 0063. A row they refuse is stored here as an instance kept it from before them: the check
// is dropped for the insert and added back NOT VALID, as the migration leaves it when a stored row breaks it.
const CHECKS = {
  services_open_start: { table: "services", rule: `open_start ~ ${CLOCK}` },
  services_open_end: { table: "services", rule: `open_end ~ ${CLOCK}` },
  venues_slot_interval: { table: "venues", rule: "slot_interval_minutes BETWEEN 1 AND 240" },
} as const;
type CheckName = keyof typeof CHECKS;

async function bypassing<T>(names: CheckName[], write: () => Promise<T>): Promise<T> {
  for (const name of names) await db.execute(sql.raw(`ALTER TABLE ${CHECKS[name].table} DROP CONSTRAINT ${name}`));
  try {
    return await write();
  } finally {
    for (const name of names) {
      const { table, rule } = CHECKS[name];
      await db.execute(sql.raw(`ALTER TABLE ${table} ADD CONSTRAINT ${name} CHECK (${rule}) NOT VALID`));
    }
  }
}

/** The check a direct write breaks, or undefined when the row is stored. */
async function violation(write: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await write();
  } catch (e) {
    const err = e as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
    expect(err.cause?.code ?? err.code).toBe("23514");
    return err.cause?.constraint ?? err.constraint ?? "unknown";
  }
  return undefined;
}

async function seedVenue(
  id: string,
  svc: Record<string, unknown>[],
  slotIntervalMinutes = 15,
  bypass: CheckName[] = [],
) {
  await bypassing(
    bypass.filter((name) => name === "venues_slot_interval"),
    () => db.insert(venues).values({ enabled: true, id, timezone: "Europe/Madrid", name: `Venue ${id}`, slotIntervalMinutes }),
  );
  if (svc.length > 0) {
    await bypassing(
      bypass.filter((name) => name !== "venues_slot_interval"),
      () => db.insert(services).values(svc.map((s) => ({ venueId: id, ...s })) as (typeof services.$inferInsert)[]),
    );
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

const truncate = () =>
  db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );

beforeAll(async () => {
  await migrateDb();
  await truncate();
});

// The bad rows go, and the checks are valid again for the files that run after this one.
afterAll(async () => {
  await truncate();
  for (const name of Object.keys(CHECKS) as CheckName[]) {
    await db.execute(sql.raw(`ALTER TABLE ${CHECKS[name].table} VALIDATE CONSTRAINT ${name}`));
  }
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

describe("the database refuses a service time or a slot interval the engine cannot use (C8)", () => {
  it("has the three checks, validated by the migration on clean rows", async () => {
    const rows = await db.execute<{ conname: string; convalidated: boolean }>(
      sql`SELECT conname, convalidated FROM pg_constraint WHERE conname IN ('services_open_start', 'services_open_end', 'venues_slot_interval') ORDER BY conname`,
    );
    expect(rows.rows).toEqual([
      { conname: "services_open_end", convalidated: true },
      { conname: "services_open_start", convalidated: true },
      { conname: "venues_slot_interval", convalidated: true },
    ]);
  });

  it("refuses a slot interval outside 1 to 240 written straight to the table", async () => {
    const insert = (id: string, slotIntervalMinutes: number) => () =>
      db.insert(venues).values({ id, timezone: "UTC", name: id, slotIntervalMinutes });
    for (const value of [0, -15, 241, 100000]) {
      expect(await violation(insert(`db-interval-${value}`, value)), String(value)).toBe("venues_slot_interval");
    }
    // 1 to 4 are below what the API takes but the engine reads them, and instances stored them before C8.
    for (const value of [1, 5, 240]) expect(await violation(insert(`db-interval-${value}`, value))).toBeUndefined();
    expect(
      await violation(() => db.update(venues).set({ slotIntervalMinutes: 0 }).where(eq(venues.id, "db-interval-5"))),
    ).toBe("venues_slot_interval");
    expect(await storedInterval("db-interval-5")).toBe(5);
  });

  it("refuses a service time that is not HH:MM from 00:00 to 24:00 written straight to the table", async () => {
    await db.insert(venues).values({ id: "db-times", timezone: "UTC", name: "db-times" });
    let n = 0;
    const insert = (openStart: string, openEnd: string) => () =>
      db.insert(services).values({ venueId: "db-times", name: `s${++n}`, openStart, openEnd });
    for (const bad of ["Infinity:00", "9:00", "19:00:00", "24:01", "25:00", "12:60", "1e3:00", "", "noon"]) {
      expect(await violation(insert(bad, "23:00")), `start ${bad}`).toBe("services_open_start");
      expect(await violation(insert("13:00", bad)), `end ${bad}`).toBe("services_open_end");
    }
    for (const [start, end] of [["00:00", "23:59"], ["20:00", "01:00"], ["13:00", "24:00"]]) {
      expect(await violation(insert(start, end)), `${start}-${end}`).toBeUndefined();
    }
    await db.insert(services).values({ venueId: "db-times", name: "lunch", openStart: "13:00", openEnd: "16:00" });
    const broken = await violation(() =>
      db.update(services).set({ openEnd: "24:30" }).where(and(eq(services.venueId, "db-times"), eq(services.name, "lunch"))),
    );
    expect(broken).toBe("services_open_end");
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
      ], 15, ["services_open_start", "services_open_end"]);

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
      await seedVenue("sb-stored-zero", [{ name: "dinner", openStart: "20:00", openEnd: "23:00" }], 0, ["venues_slot_interval"]);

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
