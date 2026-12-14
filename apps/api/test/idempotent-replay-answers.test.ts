import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { events, idempotencyKeys, services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";

const DATE = "2026-11-12";
const venueId = "replay-answers";

function post(path: string, key: string, body?: unknown) {
  return app.request(`/v1/venues/${venueId}${path}`, {
    method: "POST",
    headers: { apikey: `write-${venueId}`, "content-type": "application/json", "Idempotency-Key": key },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
  await db.insert(venues).values({ enabled: true, id: venueId, timezone: "Europe/Madrid" });
  await db.insert(services).values([{ venueId, name: "all", openStart: "00:00", openEnd: "24:00" }]);
  await db.insert(tables).values([
    { id: "1", venueId, name: "T1", seats: 4 },
    { id: "2", venueId, name: "T2", seats: 4 },
  ]);
  await addKey(db, `write-${venueId}`, "writer", [venueId], "write");
});

describe("C2 and C58: a replay answers like the first call", () => {
  it("a replayed create returns the same reservation in its current state", async () => {
    const body = { date: DATE, time: "21:00", partySize: 2 };
    const first = await post("/reservations", "h1-create", body);
    expect(first.status).toBe(200);
    const created = await first.json();
    expect(created.version).toBe(1);
    expect((await post(`/reservations/${created.id}/modify`, "h1-modify", { partySize: 3 })).status).toBe(200);

    const replay = await post("/reservations", "h1-create", body);
    expect(replay.status).toBe(200);
    const again = await replay.json();
    expect(again.id).toBe(created.id);
    expect(again.version).toBe(2);
    expect(again.partySize).toBe(3);
  });

  it("a replayed modify that changed nothing answers 200 after another write raised the version", async () => {
    const created = await (await post("/reservations", "h2-create", { date: DATE, time: "20:00", partySize: 2 })).json();
    const path = `/reservations/${created.id}/modify`;
    const noop = { time: "20:00", version: 1 };

    const first = await post(path, "h2-noop", noop);
    expect(first.status).toBe(200);
    expect((await first.json()).version).toBe(1);
    const eventsBefore = (await db.select().from(events).where(eq(events.reservationId, created.id))).length;

    expect((await post(path, "h2-change", { partySize: 3 })).status).toBe(200);

    const replay = await post(path, "h2-noop", noop);
    expect(replay.status).toBe(200);
    const body = await replay.json();
    expect(body.id).toBe(created.id);
    expect(body.version).toBe(2);

    const stored = await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, "h2-noop"));
    expect(stored).toHaveLength(1);
    const eventsAfter = (await db.select().from(events).where(eq(events.reservationId, created.id))).length;
    expect(eventsAfter).toBe(eventsBefore + 1);
  });

  it("a key stored by a change that did nothing still refuses another reservation", async () => {
    const a = await (await post("/reservations", "h2b-a", { date: "2026-11-13", time: "19:00", partySize: 2 })).json();
    const b = await (await post("/reservations", "h2b-b", { date: "2026-11-13", time: "19:00", partySize: 2 })).json();
    expect((await post(`/reservations/${a.id}/modify`, "h2b-key", { time: "19:00" })).status).toBe(200);
    expect((await post(`/reservations/${b.id}/modify`, "h2b-key", { time: "19:00" })).status).toBe(400);
  });
});
