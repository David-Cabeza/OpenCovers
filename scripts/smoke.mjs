#!/usr/bin/env node
// Smoke test of the HTTP calls an integrator makes with a `write` key of one venue: key, venue, time zone,
// availability, create, repeated create, read, guest record, modify and cancel. Plain Node, no dependencies.
//
//   OPENCOVERS_API_KEY=... node scripts/smoke.mjs [--solo-lectura]
//
//   OPENCOVERS_API_KEY    required. The key under test. It is never printed.
//   OPENCOVERS_BASE_URL   default http://localhost:3000
//   OPENCOVERS_VENUE_ID   optional. Fails when the key's venue is another one.
//   OPENCOVERS_TIMEZONE   expected venue time zone, default Europe/Madrid
//   OPENCOVERS_SMOKE_PHONE  fictional phone to book with, in E.164, default +12025550199
//
// --solo-lectura sends only GET requests: key, venue, time zone and availability.
// A venue that is not accepting reservations (`enabled` false) books nothing for a key (C108). The run that writes
// fails at availability and says so; --solo-lectura passes and says so.
// Without it the run writes. It cancels its booking, but the cancelled reservation and its guest record stay
// until an admin erases them or retention removes them, and they count against the caps of the hosted demo.
// A phone with no record yet gets one named "Smoke Test", and a later booking does not rename it.
// A venue with a notice address gets its usual notices.
//
// Exit status: 0 when every step passes, 1 when one fails, 2 on bad usage.
import { randomUUID } from "node:crypto";

const USAGE = "usage: OPENCOVERS_API_KEY=... node scripts/smoke.mjs [--solo-lectura]";
const PARTY_SIZE = 2;
// Ranges reserved for fiction: +1 NPA 555 0100 to 0199, and Ofcom's +44 20 7946 0xxx and +44 7700 900xxx. The
// engine's phone validation rejects the last one, so a run with it fails at the guest record.
const FICTIONAL_PHONE = /^(\+1[2-9]\d{2}55501\d{2}|\+442079460\d{3}|\+447700900\d{3})$/;
const SEARCH_DAYS = 30;
const NOT_ACCEPTING =
  "the venue is not accepting reservations (enabled is false): turn on Accepting reservations in Settings, or run with --solo-lectura";

class Failure extends Error {}

function check(condition, reason) {
  if (!condition) throw new Failure(reason);
}

function usage(reason) {
  console.error(`${reason}\n${USAGE}`);
  process.exit(2);
}

const args = process.argv.slice(2);
if (args.some((a) => a !== "--solo-lectura")) usage("unknown argument");
const readOnly = args.includes("--solo-lectura");

const apiKey = (process.env.OPENCOVERS_API_KEY ?? "").trim();
// fetch quotes a header value it refuses in its error message, so a malformed key stops here.
if (!/^[!-~]+$/.test(apiKey)) usage("OPENCOVERS_API_KEY is missing or holds a space or a non-ASCII character");
const base = (process.env.OPENCOVERS_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
if (!/^https?:\/\//.test(base) || !URL.canParse(base)) usage("OPENCOVERS_BASE_URL is not an http(s) URL");
const expectedVenue = process.env.OPENCOVERS_VENUE_ID || null;
const expectedZone = process.env.OPENCOVERS_TIMEZONE || "Europe/Madrid";
const phone = process.env.OPENCOVERS_SMOKE_PHONE || "+12025550199";
if (!FICTIONAL_PHONE.test(phone)) usage("OPENCOVERS_SMOKE_PHONE is not an E.164 number of a range reserved for fiction");

// No message below carries a URL, a header or a response body: they can hold the key or a contact.
async function call(method, path, { body, idempotencyKey } = {}) {
  const headers = { apikey: apiKey };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
  let status;
  let text;
  try {
    const res = await fetch(base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    status = res.status;
    text = await res.text();
  } catch (err) {
    throw new Failure(`${method} request got no answer (${err.cause?.code ?? err.name})`);
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Failure(`${method} answered ${status} with a body that is not JSON`);
  }
  if (status !== 200) {
    const code = /^[a-z_]{1,64}$/.test(json?.code) ? ` ${json.code}` : "";
    throw new Failure(`${method} answered ${status}${code}`);
  }
  return json;
}

async function step(name, run) {
  try {
    const result = await run();
    console.log(`ok    ${name}`);
    return result;
  } catch (err) {
    const reason = err instanceof Failure ? err.message : `unexpected ${err.name}`;
    console.log(`FAIL  ${name}: ${reason}`);
    throw new Failure(name);
  }
}

function dayAfterToday(timeZone, days) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const date = new Date(`${today.format(new Date())}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

async function readSlots(venuePath, date, reservationId) {
  const query = new URLSearchParams({ date, partySize: String(PARTY_SIZE) });
  if (reservationId) query.set("reservationId", reservationId);
  const { availability } = await call("GET", `${venuePath}/availability?${query}`);
  check(availability && typeof availability === "object", "the answer has no availability");
  const slots = Object.values(availability).flat();
  check(
    slots.every(
      (s) =>
        /^\d{4}-\d{2}-\d{2}$/.test(s?.date) &&
        /^\d{2}:\d{2}$/.test(s.time) &&
        typeof s.available === "boolean" &&
        typeof s.type === "string",
    ),
    "a slot lacks date, time, available or type",
  );
  return { listed: slots.length, free: slots.filter((s) => s.available) };
}

const sameSlot = (a, b) => a.date === b.date && a.time === b.time;

function checkReservation(reservation, expected) {
  for (const [field, value] of Object.entries(expected)) {
    check(reservation[field] === value, `the reservation's ${field} is not the expected one`);
  }
}

async function writeRun(venuePath, { queryDate, slot }) {
  const createKey = randomUUID();
  const create = {
    date: slot.date,
    time: slot.time,
    partySize: PARTY_SIZE,
    guest: { name: "Smoke Test", contact: phone },
  };
  const send = () => call("POST", `${venuePath}/reservations`, { body: create, idempotencyKey: createKey });
  const reservationPath = (id) => `${venuePath}/reservations/${encodeURIComponent(id)}`;
  const cancel = (id) => call("POST", `${reservationPath(id)}/cancel`, { idempotencyKey: randomUUID() });

  let open = null;
  try {
    const created = await step("create", async () => {
      const r = await send();
      check(typeof r.id === "string" && r.id, "the answer has no id");
      open = r.id;
      checkReservation(r, { status: "booked", date: slot.date, time: slot.time, partySize: PARTY_SIZE });
      check(Number.isInteger(r.version), "the answer has no version");
      return r;
    });
    const path = reservationPath(created.id);

    await step("repeated create with the same idempotency key", async () => {
      const r = await send();
      if (r.id !== created.id) {
        await cancel(r.id);
        throw new Failure("the repeat booked a second reservation");
      }
      check(r.version === created.version, "the repeat answered another version");
    });

    const read = await step("read", async () => {
      const r = await call("GET", path);
      checkReservation(r, { id: created.id, status: "booked", date: slot.date, time: slot.time, version: created.version });
      check(r.guest?.contact === phone, "the stored contact differs from the one sent");
      return r;
    });

    await step("guest record for a fictional phone", async () => {
      check(read.guest.guestId, "the reservation has no guestId");
      const { guests } = await call("GET", `${venuePath}/guests?${new URLSearchParams({ contact: phone })}`);
      check(guests?.length === 1, "searching the phone did not find exactly one guest");
      check(guests[0].id === read.guest.guestId && guests[0].phone === phone, "the guest found is not the booking's");
      const guest = await call("GET", `${venuePath}/guests/${encodeURIComponent(read.guest.guestId)}`);
      check(guest.reservations?.some((r) => r.id === created.id), "the guest record does not list the booking");
    });

    const modified = await step("modify", async () => {
      const next = (await readSlots(venuePath, queryDate, created.id)).free.find((s) => !sameSlot(s, slot));
      check(next, "no other free time on that day to move to");
      const r = await call("POST", `${path}/modify`, {
        body: { date: next.date, time: next.time, partySize: PARTY_SIZE, version: created.version, notifyGuest: false },
        idempotencyKey: randomUUID(),
      });
      const moved = { id: created.id, status: "booked", date: next.date, time: next.time };
      checkReservation(r, moved);
      check(r.version > created.version, "the version did not grow");
      checkReservation(await call("GET", path), { ...moved, version: r.version });
      return r;
    });

    await step("cancel", async () => {
      const r = await cancel(created.id);
      checkReservation(r, { id: created.id, status: "cancelled" });
      check(r.version > modified.version, "the version did not grow");
      checkReservation(await call("GET", path), { status: "cancelled", version: r.version });
      open = null;
    });
  } finally {
    if (open) {
      await step(`cleanup, cancel reservation ${open}`, () => cancel(open)).catch(() => {});
    }
  }
}

async function main() {
  console.log(readOnly ? "smoke: read only" : "smoke: read and write");

  const venue = await step("key and venue", async () => {
    const { venues } = await call("GET", "/v1/venues");
    check(Array.isArray(venues), "the answer has no venues");
    check(venues.length === 1, `the key reaches ${venues.length} venues, expected 1`);
    check(venues[0].role === "write", "the key's role is not write");
    check(!expectedVenue || venues[0].id === expectedVenue, "the key's venue is not OPENCOVERS_VENUE_ID");
    return venues[0];
  });
  const venuePath = `/v1/venues/${encodeURIComponent(venue.id)}`;

  await step(`time zone is ${expectedZone}`, async () => {
    check(venue.timezone === expectedZone, `the venue's time zone is ${venue.timezone}`);
  });

  const found = await step("availability", async () => {
    const needed = readOnly ? 1 : 2;
    let listed = 0;
    for (let days = 1; days <= SEARCH_DAYS; days++) {
      const queryDate = dayAfterToday(venue.timezone, days);
      const slots = await readSlots(venuePath, queryDate);
      listed += slots.listed;
      if (new Set(slots.free.map((s) => `${s.date} ${s.time}`)).size >= needed) {
        return { queryDate, slot: slots.free[0] };
      }
    }
    if (venue.enabled === false) {
      check(readOnly, NOT_ACCEPTING);
      check(listed > 0, `no day in the next ${SEARCH_DAYS} lists a time for ${PARTY_SIZE}`);
      return null;
    }
    throw new Failure(`no day in the next ${SEARCH_DAYS} has ${needed} free time(s) for ${PARTY_SIZE}`);
  });
  if (!found) console.log("note  the venue is not accepting reservations (enabled is false), so a key reads no time free");

  if (!readOnly) await writeRun(venuePath, found);
}

try {
  await main();
  console.log("smoke: passed");
} catch (err) {
  console.log(err instanceof Failure ? "smoke: failed" : `smoke: failed, unexpected ${err.name}`);
  process.exitCode = 1;
}
