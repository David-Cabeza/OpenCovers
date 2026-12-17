// C91: the upgrade of a database that already holds events. It builds one at the schema before the history column, in
// its own database, so the shared test database is left alone.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { saturdayAhead } from "./dates";

const { admin, name } = vi.hoisted(() => {
  const admin = process.env.DATABASE_URL!;
  const name = "opencovers_upgrade_test";
  const url = new URL(admin);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.href;
  return { admin, name };
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { addKey } from "../src/lib/api-keys";
import { migrateBefore, serverOn } from "./upgrade-helpers";

const DATE = saturdayAhead();

const onServer = serverOn(admin);

beforeAll(async () => {
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await onServer(`CREATE DATABASE ${name}`);
  await migrateBefore("0051_event_placement");
}, 60_000);

afterAll(async () => {
  await db.$client.end();
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
});

describe("C91 on a database with events from before it", () => {
  it("leaves old events without a history and records it from then on", async () => {
    await db.execute(sql`insert into venues (id, timezone) values ('old', 'Europe/Madrid')`);
    await db.execute(sql`insert into services (venue_id, name, open_start, open_end) values ('old', 'dinner', '19:00', '23:30')`);
    await db.execute(sql`insert into tables (id, venue_id, name, seats) values ('a', 'old', 'a', 4)`);
    await db.execute(sql`
      insert into reservations (id, venue_id, date, service, party_size, starts_at, ends_at, status, version, booked_via, basis, owner_principal)
      values ('r-old', 'old', ${DATE}, 'dinner', 2,
        (${DATE}::date + time '20:00') at time zone 'Europe/Madrid',
        (${DATE}::date + time '22:00') at time zone 'Europe/Madrid', 'booked', 2, 'k', 'agent', 'k')`);
    await db.execute(sql`
      insert into events (venue_id, type, reservation_id, version)
      values ('old', 'created', 'r-old', 1), ('old', 'modified', 'r-old', 2)`);

    await migrateDb();
    await addKey(db, "old-key", "old", ["old"], "write");
    const headers = { apikey: "old-key", "Content-Type": "application/json", "Idempotency-Key": "after-upgrade" };
    const read = async (path: string) =>
      (await (await app.request(`/v1/venues/old${path}`, { headers })).json()) as any;

    const moved = await app.request("/v1/venues/old/reservations/r-old/modify", {
      method: "POST",
      headers,
      body: JSON.stringify({ time: "21:00", version: 2 }),
    });
    expect(moved.status).toBe(200);

    const { events } = await read("/events");
    expect(events.map((e: any) => [e.type, e.changed])).toEqual([
      ["created", undefined],
      ["modified", undefined],
      // The old row held no table, so the move also gave it one.
      ["modified", ["time", "tables"]],
    ]);
    expect(events[1]).not.toHaveProperty("changed");
    const { entries } = await read("/reservations/r-old/trace");
    expect(entries.map((e: any) => e.placement?.to.time)).toEqual([undefined, undefined, "21:00"]);
    expect(entries[1]).not.toHaveProperty("placement");
  });
});
