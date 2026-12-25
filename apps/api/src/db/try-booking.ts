// pnpm db:try-booking DATABASE. Books once, through the HTTP API of this build, in a venue it makes up. `instalar.sh`
// runs it on a throwaway copy of the data before it opens a new version (ADR-0059). Never on the database in use: it
// refuses that name, and any name that is not the one it is connected to.
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import app from "../app";
import { addKey } from "../lib/api-keys";
import { db } from "./client";
import { reservations, services, tables, venues } from "./schema";

const wanted = process.argv[2];
const { rows: [{ name }] } = await db.execute<{ name: string }>(sql`select current_database() as name`);
if (!wanted || wanted === "opencovers" || wanted !== name) {
  console.error("usage: pnpm db:try-booking DATABASE, the throwaway copy it is connected to");
  process.exit(2);
}

const venueId = randomUUID();
const key = randomUUID();
await db.insert(venues).values({ id: venueId, name: "Prueba", timezone: "Europe/Madrid", enabled: true });
await db.insert(services).values({ venueId, name: "prueba", openStart: "12:00", openEnd: "23:00" });
await db.insert(tables).values({ id: "prueba", venueId, name: "Prueba", seats: 4 });
await addKey(db, key, "try-booking", [venueId], "write");

const date = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
const res = await app.request(`/v1/venues/${venueId}/reservations`, {
  method: "POST",
  headers: { apikey: key, "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
  body: JSON.stringify({ date, time: "20:00", partySize: 2, guest: { name: "Prueba", contact: "+34600000000" } }),
});
const answer = await res.text();
const saved = await db.$count(reservations, and(eq(reservations.venueId, venueId), eq(reservations.status, "booked")));
if (res.status !== 200 || saved !== 1) {
  console.error(`try-booking failed: the API answered ${res.status} ${answer.slice(0, 200)}, and ${saved} bookings were saved`);
  process.exit(1);
}
console.log("try-booking: 1 booking saved");
process.exit(0);
