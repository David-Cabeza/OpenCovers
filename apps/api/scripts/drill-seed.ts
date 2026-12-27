// Invented data for scripts/drill.test.mjs, written through the engine so the drill's queries see the rows real use
// leaves: bookings in every status, a cancel, a move, walk-ins, the waitlist, a guest merge and an erasure. The
// database DATABASE_URL names must be a throwaway one. Every guest string starts with "Zzdrill" or ends in
// "@drill.invalid", so a test can look for them in the drill's output.
import { eq } from "drizzle-orm";
import { db } from "../src/db/client";
import { guests, reservations, services, tables, venues } from "../src/db/schema";
import { mergeGuest } from "../src/lib/guests";
import { cancelReservation, createReservation, modifyReservation, setStatus, walkIn } from "../src/lib/reservations";
import { addDays, localDateTime } from "../src/lib/time";
import { erase } from "../src/lib/venue";
import { addWaitlist, seatWaitlist } from "../src/lib/waitlist";

const VENUE = "drill-venue";
const timezone = "Europe/Madrid";

await db.insert(venues).values({ id: VENUE, name: "Drill", timezone, enabled: true, noticeAddress: "avisos@drill.invalid" });
await db.insert(services).values({ venueId: VENUE, name: "All day", openStart: "00:00", openEnd: "24:00" });
await db.insert(tables).values([2, 2, 4, 4, 6, 8].map((seats, i) => ({ id: `t${i + 1}`, venueId: VENUE, name: `T${i + 1}`, seats })));

let n = 0;
const key = () => `drill-${++n}`;
function ok<T extends { ok: boolean }>(result: T): T & { ok: true } {
  if (!result.ok) throw new Error(`seed step ${n} failed: ${JSON.stringify(result)}`);
  return result as T & { ok: true };
}
const today = localDateTime(new Date(), timezone).date;
const ahead = addDays(today, 7);
// A booking of a later night can be neither seated nor marked as a no-show, and one of an earlier night can be both,
// whatever the hour the seed runs at.
const over = addDays(today, -2);
const book = async (i: number, time: string, date = ahead) =>
  ok(await createReservation(db, VENUE, { date, time, partySize: 2, guestName: `Zzdrill ${i}`, guestContact: `guest${i}@drill.invalid`, commentary: `Zzdrill note ${i}` }, key())).id;

await book(1, "13:00");
const cancelled = await book(2, "13:00");
ok(await cancelReservation(db, VENUE, cancelled, key(), null));
const moved = await book(3, "15:00");
ok(await modifyReservation(db, VENUE, moved, { time: "17:00", version: 1 }, key()));
const seated = await book(4, "19:00", over);
ok(await setStatus(db, VENUE, seated, "seated", key(), null));
const attended = await book(5, "21:00", over);
ok(await setStatus(db, VENUE, attended, "seated", key(), null));
ok(await setStatus(db, VENUE, attended, "attended", key(), null));
const noShow = await book(6, "11:00", over);
ok(await setStatus(db, VENUE, noShow, "no_show", key(), null));

ok(await walkIn(db, VENUE, { partySize: 2, guestName: "Zzdrill walk", guestContact: "walk@drill.invalid" }, key()));
const waiting = ok(await addWaitlist(db, VENUE, { partySize: 2, guestName: "Zzdrill queue", guestContact: "queue@drill.invalid" }, key()));
ok(await seatWaitlist(db, VENUE, waiting.id, key(), null));
ok(await addWaitlist(db, VENUE, { partySize: 4, guestName: "Zzdrill waits", guestContact: "waits@drill.invalid" }, key()));

const guestOf = async (id: string) => (await db.select({ id: reservations.guestId }).from(reservations).where(eq(reservations.id, id)))[0].id!;
const source = await guestOf(await book(7, "09:00"));
const target = await guestOf(await book(8, "10:00"));
ok(await mergeGuest(db, VENUE, source, target, key(), "drill"));

const forgotten = await guestOf(await book(9, "08:00"));
await erase(db, VENUE, forgotten);

if ((await db.select().from(guests).where(eq(guests.id, forgotten))).length > 0) throw new Error("the erasure left the guest");
process.exit(0);
