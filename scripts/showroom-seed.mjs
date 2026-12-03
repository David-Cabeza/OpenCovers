#!/usr/bin/env node
// Fills our own demo instance ("showroom") with one invented restaurant: venue, tables, services and bookings dated
// from the night running (ADR-0031). Plain Node, no dependencies. Everything goes through the HTTP API with a staff
// session, so the engine's rules apply. scripts/showroom-reset.sh runs it inside the api container.
//
//   SHOWROOM_EMAIL=... SHOWROOM_PASSWORD=... node scripts/showroom-seed.mjs [--setup-only | --check]
//
//   SHOWROOM_EMAIL, SHOWROOM_PASSWORD  required. The account that owns the instance. Never printed.
//   SHOWROOM_BASE_URL    default http://localhost:3000. Loopback only.
//   SHOWROOM_ORIGIN      the instance's public URL, which sign-in checks. Default: SHOWROOM_BASE_URL.
//   SHOWROOM_VENUE_NAME  default "El Patio de la Encina"
//
// With no flag: venue, settings, tables, services, bookings, then a summary of what the instance holds.
// --setup-only: everything but the bookings. --check: signs in and checks the venue, writes nothing else.
//
// It touches a venue only when the account has no venue (it creates one) or exactly one with the showroom's name, and
// it adds bookings only to a venue that never had one. It refuses a demo-mode API and any host but this machine.
// Every guest is invented and has an example.com address.
//
// Exit status: 0 done, 1 refused or failed, 2 bad usage.
import { randomUUID } from "node:crypto";

const USAGE = "usage: SHOWROOM_EMAIL=... SHOWROOM_PASSWORD=... node scripts/showroom-seed.mjs [--setup-only | --check]";

const TIMEZONE = "Europe/Madrid";
const DAY_CHANGE = "05:00";
const TURN_MINUTES = 90;

const CONFIG = {
  // The integrator's key and the widget book only on a venue that accepts bookings (C108), and that needs a notice
  // address. The address is invented and no mail leaves.
  enabled: true,
  noticeAddress: "avisos@example.invalid",
  notificationsEnabled: false,
  slotIntervalMinutes: 30,
  leadTimeMinutes: 0,
  lastSeatingOffsetMinutes: 0,
  turnTimes: [{ upTo: 8, minutes: TURN_MINUTES }],
  overbookingCeiling: 0,
  maxAdvanceDays: 60,
  // No limit per guest and night: a demo diner books, cancels and books again.
  maxActivePerGuestPerDay: null,
  blockedDates: [],
  dayChangeTime: DAY_CHANGE,
  phoneCountry: "ES",
};

const SERVICES = [
  { name: "Comidas", openStart: "13:00", openEnd: "16:00", minPartySize: 1, maxPartySize: 8 },
  { name: "Cenas", openStart: "20:00", openEnd: "23:30", minPartySize: 1, maxPartySize: 8 },
];

const TABLES = [
  { id: "1", name: "Mesa 1", seats: 2, zone: "Sala", shape: "square", x: 60, y: 60 },
  { id: "2", name: "Mesa 2", seats: 2, zone: "Sala", shape: "square", x: 200, y: 60 },
  { id: "3", name: "Mesa 3", seats: 4, zone: "Sala", shape: "round", x: 340, y: 60 },
  { id: "4", name: "Mesa 4", seats: 4, zone: "Sala", shape: "round", x: 60, y: 200 },
  { id: "5", name: "Mesa 5", seats: 4, zone: "Sala", shape: "round", x: 200, y: 200 },
  { id: "6", name: "Mesa 6", seats: 6, zone: "Sala", shape: "rect", x: 340, y: 200 },
  { id: "T1", name: "Terraza 1", seats: 2, zone: "Terraza", shape: "square", x: 600, y: 60 },
  { id: "T2", name: "Terraza 2", seats: 2, zone: "Terraza", shape: "square", x: 600, y: 200 },
  { id: "T3", name: "Terraza 3", seats: 4, zone: "Terraza", shape: "round", x: 740, y: 60 },
];

const GUESTS = [
  "Alicia Montero", "Bruno Salas", "Clara Ibarra", "Dario Quintana", "Emma Robledo", "Fabio Cano",
  "Gloria Pastor", "Hugo Lozano", "Ines Carrasco", "Joel Vicente", "Laura Arroyo", "Mateo Duran",
  "Nerea Pardo", "Oliver Rubio", "Pilar Medina", "Quim Ferrer", "Rosa Benitez", "Samuel Ortega",
  "Teresa Gallego", "Unai Redondo", "Vera Castillo", "Xavier Nieto", "Yolanda Prieto", "Zoe Marcos",
];

const LUNCH = [["13:30", 2], ["14:00", 4], ["14:30", 2]];
const DINNER = [["20:30", 2], ["21:00", 4], ["21:30", 6], ["22:30", 2]];
const FIRST_NIGHT = -1;
const LAST_NIGHT = 6;

// Tomorrow at 21:00 every table is taken, so the demo can show a full time with a free one after it and at lunch.
const FULL = { night: 1, time: "21:00", freeSameService: "22:30", freeOtherService: "14:00" };

const NOTES = { "0 21:00": "Cumpleaños, traen la tarta", "2 14:00": "Si hay sitio, en la terraza" };

class Failure extends Error {}

function check(condition, reason) {
  if (!condition) throw new Failure(reason);
}

function usage(reason) {
  console.error(`${reason}\n${USAGE}`);
  process.exit(2);
}

// Flags only: the script also runs from stdin (`node --input-type=module -`), where argv holds no script path.
const flags = process.argv.slice(1).filter((a) => a.startsWith("-") && a !== "-");
if (flags.some((f) => f !== "--setup-only" && f !== "--check") || flags.length > 1) usage("unknown argument");
const setupOnly = flags.includes("--setup-only");
const checkOnly = flags.includes("--check");

const email = process.env.SHOWROOM_EMAIL ?? "";
const password = process.env.SHOWROOM_PASSWORD ?? "";
if (!email || !password) usage("SHOWROOM_EMAIL and SHOWROOM_PASSWORD are required");
const base = (process.env.SHOWROOM_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
if (!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(base)) {
  usage("SHOWROOM_BASE_URL must be an API on this machine, such as http://localhost:3000");
}
const origin = process.env.SHOWROOM_ORIGIN || base;
const venueName = process.env.SHOWROOM_VENUE_NAME || "El Patio de la Encina";

let cookie = "";

// No message below carries a header or a body: they can hold the password or the session.
async function call(method, path, { body, idempotent } = {}) {
  const headers = { origin };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  if (idempotent) headers["idempotency-key"] = randomUUID();
  const what = `${method} ${path.split("?")[0]}`;
  let res;
  let text;
  try {
    res = await fetch(base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    text = await res.text();
  } catch (err) {
    throw new Failure(`${what} got no answer (${err.cause?.code ?? err.name})`);
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Failure(`${what} answered ${res.status} with a body that is not JSON`);
  }
  if (res.status >= 300) {
    const code = /^[A-Za-z_]{1,64}$/.test(json?.code) ? ` ${json.code}` : "";
    throw new Failure(`${what} answered ${res.status}${code}`);
  }
  return { json, headers: res.headers };
}

const get = async (path) => (await call("GET", path)).json;

const wallClock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The night running at `now`: before the day change, the previous calendar date (ADR-0031). */
function currentNight(now) {
  const [date, time] = wallClock.format(now).split(" ");
  return time < DAY_CHANGE ? addDays(date, -1) : date;
}

/** Minutes of wall clock since a booking started. Negative when it is still ahead. */
function minutesSince(date, time, now) {
  const wall = (value) => Date.parse(`${value.replace(" ", "T")}:00Z`);
  return (wall(wallClock.format(now)) - wall(`${date} ${time}`)) / 60_000;
}

// Every time here is after the day change, so a booking's calendar date is its night.
function planBookings(now) {
  const tonight = currentNight(now);
  const plan = [];
  let guest = 0;
  const add = (night, time, partySize, extra = {}) => {
    const name = GUESTS[guest++ % GUESTS.length];
    const date = addDays(tonight, night);
    plan.push({
      night,
      date,
      time,
      partySize,
      name,
      contact: `${name.toLowerCase().replace(" ", ".")}@example.com`,
      commentary: NOTES[`${night} ${time}`] ?? "",
      ...extra,
    });
  };
  for (let night = FIRST_NIGHT; night <= LAST_NIGHT; night++) {
    let slots = night === FULL.night ? LUNCH : [...LUNCH, ...DINNER];
    if (night > 2) slots = slots.filter((_, i) => (i + night) % 2 === 0);
    for (const [time, partySize] of slots) add(night, time, partySize);
    if (night === FULL.night) {
      // One booking per table at its size, each naming its table, so nothing is left at that time.
      for (const table of TABLES) add(night, FULL.time, table.seats, { tables: [table.id] });
    }
  }
  return plan;
}

/** The status changes that bring a booking to where it would be by now. */
function history(booking, indexInNight, now) {
  if (booking.night < 0) {
    if (indexInNight === 2) return ["cancel"];
    if (indexInNight === 5) return ["no_show"];
    return ["seated", "attended"];
  }
  const ago = minutesSince(booking.date, booking.time, now);
  if (booking.night > 0 || ago < 0) return [];
  return ago < TURN_MINUTES ? ["seated"] : ["seated", "attended"];
}

async function signIn() {
  const demo = await get("/api/demo/status");
  check(demo.enabled === false, "this API runs in demo mode: it is the public demo, not the showroom");
  const { headers } = await call("POST", "/api/auth/sign-in/email", { body: { email, password } });
  cookie = headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  check(cookie, "sign-in returned no session");
}

async function findVenue() {
  const { venues } = await get("/v1/venues");
  if (venues.length === 0) return null;
  check(venues.length === 1, `the account reaches ${venues.length} venues, the showroom has one`);
  check(venues[0].name === venueName, `the account's venue is not "${venueName}": this is not the showroom`);
  check(venues[0].timezone === TIMEZONE, `the venue's time zone is not ${TIMEZONE}`);
  check(venues[0].role === "admin", "the account is not an admin of the venue");
  return venues[0].id;
}

async function checkDietaryOff(path) {
  const config = await get(`${path}/config`);
  check(config.dietaryEnabled === false, "DIETARY is on: the showroom runs with it off");
}

async function checkNeverBooked(path) {
  const { events } = await get(`${path}/events?limit=1`);
  const { guests } = await get(`${path}/guests?limit=1`);
  check(events.length === 0 && guests.length === 0, "the venue already has bookings: use showroom-reset.sh");
}

async function setUp(path) {
  const saved = (await call("PUT", `${path}/config`, { body: CONFIG })).json;
  for (const [field, value] of Object.entries(CONFIG)) {
    check(JSON.stringify(saved[field]) === JSON.stringify(value), `the venue kept another ${field}`);
  }
  for (const service of SERVICES) await call("POST", `${path}/services`, { body: service });
  for (const { x, y, ...table } of TABLES) {
    await call("POST", `${path}/tables`, { body: table });
    await call("PATCH", `${path}/tables/${table.id}`, { body: { x, y, rotation: 0 } });
  }
}

async function book(path, now) {
  const inNight = new Map();
  for (const booking of planBookings(now)) {
    const index = inNight.get(booking.night) ?? 0;
    inNight.set(booking.night, index + 1);
    const { date, time, partySize, tables, name, contact, commentary } = booking;
    const made = await call("POST", `${path}/reservations`, {
      idempotent: true,
      body: { date, time, partySize, tables, commentary, guest: { name, contact } },
    }).catch((err) => {
      throw new Failure(`booking night ${booking.night} at ${time}: ${err.message}`);
    });
    const reservation = `${path}/reservations/${made.json.id}`;
    for (const step of history(booking, index, now)) {
      if (step === "cancel") await call("POST", `${reservation}/cancel`, { idempotent: true });
      else await call("POST", `${reservation}/status`, { idempotent: true, body: { status: step } });
    }
  }
}

async function isFree(path, date, service, time) {
  const { availability } = await get(`${path}/availability?date=${date}&partySize=2`);
  const slot = availability[service]?.find((s) => s.time === time);
  check(slot, `no ${service} time at ${time} on ${date}`);
  return slot.available;
}

// Two resets of the same instance on the same night print the same lines. Only the statuses of tonight follow the
// clock, so they are left out.
async function summary(venueId, path, now) {
  const tonight = currentNight(now);
  const config = await get(`${path}/config`);
  const { tables } = await get(`${path}/tables`);
  const { services } = await get(`${path}/services`);
  const { keys } = await get(`${path}/keys`);
  console.log("showroom state");
  console.log(`  venue: ${venueName}, id ${venueId}, ${TIMEZONE}`);
  console.log(`  keys: ${keys.map((k) => `${k.principal} (${k.role})`).sort().join(", ") || "none"}`);
  console.log(`  tables: ${tables.length}, ${tables.reduce((sum, t) => sum + t.seats, 0)} seats`);
  console.log(`  services: ${services.map((s) => `${s.name} ${s.openStart}-${s.openEnd}`).sort().join(", ")}`);
  console.log(`  limit per guest and night: ${config.maxActivePerGuestPerDay ?? "none"}; dietary: off`);
  console.log(`  tonight: ${tonight} (the night changes at ${config.dayChangeTime})`);
  for (let night = FIRST_NIGHT; night <= LAST_NIGHT; night++) {
    const { reservations } = await get(`${path}/agenda?night=${addDays(tonight, night)}`);
    const covers = reservations.reduce((sum, r) => sum + r.partySize, 0);
    const statuses = new Map();
    for (const r of reservations) statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1);
    const detail =
      night === 0
        ? "statuses follow the clock"
        : [...statuses].map(([status, n]) => `${status} ${n}`).sort().join(", ");
    console.log(`  night ${night > 0 ? "+" : ""}${night}: ${reservations.length} bookings, ${covers} covers, ${detail}`);
  }
  const date = addDays(tonight, FULL.night);
  check(!(await isFree(path, date, "Cenas", FULL.time)), `night +${FULL.night} at ${FULL.time} is not full`);
  check(await isFree(path, date, "Cenas", FULL.freeSameService), `${FULL.freeSameService} is not free`);
  check(await isFree(path, date, "Comidas", FULL.freeOtherService), `${FULL.freeOtherService} is not free`);
  console.log(`  night +${FULL.night} for 2: ${FULL.time} full, ${FULL.freeSameService} and ${FULL.freeOtherService} free`);
}

async function main() {
  const now = new Date();
  await signIn();
  let venueId = await findVenue();
  if (checkOnly) {
    check(venueId, "the account has no venue yet");
    await checkDietaryOff(`/v1/venues/${venueId}`);
    console.log("seed: check passed");
    return;
  }
  if (!venueId) {
    venueId = (await call("POST", "/v1/venues", { body: { name: venueName, timezone: TIMEZONE } })).json.venue.id;
    console.log("seed: venue created");
  }
  const path = `/v1/venues/${venueId}`;
  await checkDietaryOff(path);
  await checkNeverBooked(path);
  await setUp(path);
  if (setupOnly) {
    console.log(`seed: "${venueName}" is set up, id ${venueId}`);
    return;
  }
  await book(path, now);
  await summary(venueId, path, now);
}

try {
  await main();
} catch (err) {
  console.error(`seed: failed: ${err instanceof Failure ? err.message : `unexpected ${err.name}`}`);
  process.exitCode = 1;
} finally {
  if (cookie) await call("POST", "/api/auth/sign-out", { body: {} }).catch(() => {});
}
