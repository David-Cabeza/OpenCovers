#!/usr/bin/env node
// Runs the flows of docs/feature-map.md that scripts/smoke.mjs does not: the waitlist, erasure and venue isolation.
// It talks to a running API over HTTP and prints one line per step, `ok` or `FAIL`, with the evidence a reviewer
// reads (status codes and counts). It never prints a key, a guest name or a contact.
//
//   pnpm --filter @opencovers/api verify:seed      # prints the VERIFY_* variables for a throwaway database
//   node scripts/verify-flow.mjs                   # reads them from the environment
//
// Env: OPENCOVERS_BASE_URL (default http://localhost:3000), VERIFY_VENUE_ID, VERIFY_OTHER_VENUE_ID,
// VERIFY_ADMIN_KEY, VERIFY_OTHER_ADMIN_KEY, VERIFY_WRITE_KEY. Exit 0 pass, 1 fail, 2 bad usage.
// Use it only against a database you can throw away: erasure cannot be undone.

const BASE = (process.env.OPENCOVERS_BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const { VERIFY_VENUE_ID: A, VERIFY_OTHER_VENUE_ID: B, VERIFY_ADMIN_KEY: KEY_A, VERIFY_OTHER_ADMIN_KEY: KEY_B, VERIFY_WRITE_KEY: KEY_W } = process.env;
if (!A || !B || !KEY_A || !KEY_B || !KEY_W) {
  console.error("Missing VERIFY_VENUE_ID, VERIFY_OTHER_VENUE_ID, VERIFY_ADMIN_KEY, VERIFY_OTHER_ADMIN_KEY or VERIFY_WRITE_KEY. Run verify:seed first.");
  process.exit(2);
}
if (new URL(BASE).hostname !== "localhost" && new URL(BASE).hostname !== "127.0.0.1") {
  console.error("Refusing to run: erasure cannot be undone and this script only runs against localhost.");
  process.exit(2);
}

class Failure extends Error {}
const check = (ok, why) => {
  if (!ok) throw new Failure(why);
};

async function call(method, path, { key, body, idem = method === "POST" } = {}) {
  const headers = { "content-type": "application/json" };
  if (key) headers.apikey = key;
  if (idem) headers["idempotency-key"] = crypto.randomUUID();
  const res = await fetch(`${BASE}/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  return { status: res.status, json };
}

let failed = 0;
async function step(name, fn) {
  try {
    const evidence = await fn();
    console.log(`ok    ${name}${evidence ? ` (${evidence})` : ""}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}: ${e instanceof Failure ? e.message : `unexpected ${e}`}`);
  }
}

// Invented guests, one per run, so a repeat run on the same database does not meet the last run's blocked contact.
const run = crypto.randomUUID().slice(0, 8);
const contact = `verify-${run}@example.com`;
const bystander = `verify-bystander-${run}@example.com`;
const V = (id) => `/venues/${id}`;
let entryId;
let reservationId;
let guestId;
let bystanderEntryId;

console.log(`verify-flow against ${BASE}, venues ${A} and ${B}`);

console.log("\nflow 3: waitlist");
await step("add a party to the waitlist", async () => {
  const r = await call("POST", `${V(A)}/waitlist`, { key: KEY_A, body: { partySize: 2, guest: { name: "Verify Guest", contact } } });
  check(r.status === 201, `expected 201, got ${r.status}`);
  const mine = r.json?.entries?.find((e) => e.guestContact === contact);
  check(mine?.status === "waiting", "the new entry is not waiting");
  entryId = mine.id;
  return `201, status ${mine.status}`;
});
await step("a second party for the bystander waits too", async () => {
  const r = await call("POST", `${V(A)}/waitlist`, { key: KEY_A, body: { partySize: 4, guest: { name: "Verify Bystander", contact: bystander } } });
  check(r.status === 201, `expected 201, got ${r.status}`);
  bystanderEntryId = r.json.entries.find((e) => e.guestContact === bystander)?.id;
  check(bystanderEntryId, "the bystander entry is missing");
});
await step("seat the first party as a walk-in", async () => {
  const r = await call("POST", `${V(A)}/waitlist/${entryId}/seat`, { key: KEY_A, body: {} });
  check(r.status === 200, `expected 200, got ${r.status}`);
  check(r.json.status === "seated", `reservation status is ${r.json.status}`);
  check(r.json.tables?.length > 0, "no table was assigned");
  reservationId = r.json.id;
  guestId = r.json.guest?.guestId;
  check(guestId, "the reservation has no guest record");
  return `200, seated, ${r.json.tables.length} table`;
});
await step("seating the same entry again is refused", async () => {
  const r = await call("POST", `${V(A)}/waitlist/${entryId}/seat`, { key: KEY_A, body: {} });
  check(r.status === 409, `expected 409, got ${r.status}`);
  check(r.json?.code === "invalid_transition", `expected invalid_transition, got ${r.json?.code}`);
  return `409 ${r.json.code}`;
});

console.log("\nflow 4: erasure");
await step("a write key cannot erase", async () => {
  const r = await call("POST", `${V(A)}/erasure`, { key: KEY_W, body: { guestId } });
  check(r.status === 403, `expected 403, got ${r.status}`);
  check(r.json?.code === "forbidden", `expected forbidden, got ${r.json?.code}`);
  const still = await call("GET", `${V(A)}/reservations/${reservationId}`, { key: KEY_A });
  check(still.json?.guest?.contact === contact, "the refused erasure changed the reservation");
  return `403 ${r.json.code}, data intact`;
});
await step("erase the guest as an admin", async () => {
  const r = await call("POST", `${V(A)}/erasure`, { key: KEY_A, body: { guestId } });
  check(r.status === 200, `expected 200, got ${r.status}`);
  check(r.json.erasedReservations === 1, `erasedReservations ${r.json.erasedReservations}`);
  check(r.json.erasedGuests === 1, `erasedGuests ${r.json.erasedGuests}`);
  check(r.json.erasedWaitlistEntries >= 0, "no waitlist count");
  check(typeof r.json.blockedUntil === "string", "no blockedUntil: the sealed copy was not kept");
  return `200, ${r.json.erasedReservations} reservation, ${r.json.erasedGuests} guest, sealed until ${r.json.blockedUntil.slice(0, 10)}`;
});
await step("the reservation keeps its counts and loses the guest", async () => {
  const r = await call("GET", `${V(A)}/reservations/${reservationId}`, { key: KEY_A });
  check(r.status === 200, `expected 200, got ${r.status}`);
  check(r.json.partySize === 2 && r.json.status === "seated", "date, party size or status was lost");
  check(!r.json.guest?.name && !r.json.guest?.contact, "the guest's name or contact is still there");
  check(r.json.guest?.consent === "unknown", `consent is ${r.json.guest?.consent}`);
});
await step("the erased reservation can still be closed, so its table is free for the next run", async () => {
  const r = await call("POST", `${V(A)}/reservations/${reservationId}/status`, { key: KEY_A, body: { status: "attended" } });
  check(r.status === 200, `expected 200, got ${r.status}`);
  check(r.json.status === "attended", `status is ${r.json.status}`);
  return "200, attended";
});
await step("the contact no longer finds a reservation", async () => {
  const day = new Date().toISOString().slice(0, 10);
  const r = await call("GET", `${V(A)}/reservations/search?dateStart=${day}&dateEnd=${day}&q=${encodeURIComponent(contact)}`, { key: KEY_A });
  check(r.status === 200, `expected 200, got ${r.status}`);
  check(!JSON.stringify(r.json).includes(contact), "the contact is still on a reservation");
});
await step("the event feed says `erased` and carries no contact", async () => {
  const r = await call("GET", `${V(A)}/events?limit=200`, { key: KEY_A });
  check(r.status === 200, `expected 200, got ${r.status}`);
  const events = r.json?.events ?? [];
  const erased = events.filter((e) => e.type === "erased");
  check(erased.length >= 1, "no `erased` event");
  check(!JSON.stringify(events).includes(contact), "the feed carries the erased contact");
  return `${erased.length} erased event`;
});
await step("another guest's waitlist entry survives", async () => {
  const r = await call("GET", `${V(A)}/waitlist`, { key: KEY_A });
  check(r.status === 200, `expected 200, got ${r.status}`);
  check(r.json.entries.some((e) => e.id === bystanderEntryId && e.status === "waiting"), "the bystander entry is gone");
});

console.log("\nflow 5: isolation between venues");
await step("a key of venue A reads nothing of venue B", async () => {
  const r = await call("GET", `${V(B)}/tables`, { key: KEY_A });
  check(r.status === 404 && r.json?.code === "venue_not_found", `expected 404 venue_not_found, got ${r.status} ${r.json?.code}`);
  return `404 ${r.json.code}`;
});
await step("a key of venue A cannot write to venue B", async () => {
  const before = await call("GET", `${V(B)}/waitlist`, { key: KEY_B });
  const r = await call("POST", `${V(B)}/waitlist`, { key: KEY_A, body: { partySize: 2, guest: { name: "Verify Intruder", contact: `verify-intruder-${run}@example.com` } } });
  check(r.status === 404 && r.json?.code === "venue_not_found", `expected 404 venue_not_found, got ${r.status} ${r.json?.code}`);
  const after = await call("GET", `${V(B)}/waitlist`, { key: KEY_B });
  check(after.json.entries.length === before.json.entries.length, "the refused write left an entry in venue B");
  return `404 ${r.json.code}, venue B unchanged at ${after.json.entries.length}`;
});
await step("a key of venue A cannot erase in venue B", async () => {
  const r = await call("POST", `${V(B)}/erasure`, { key: KEY_A, body: { guestId: crypto.randomUUID() } });
  check(r.status === 404 && r.json?.code === "venue_not_found", `expected 404 venue_not_found, got ${r.status} ${r.json?.code}`);
  return `404 ${r.json.code}`;
});
await step("a venue that does not exist answers like venue B", async () => {
  const r = await call("GET", `${V("verify-none")}/tables`, { key: KEY_A });
  check(r.status === 404 && r.json?.code === "venue_not_found", `expected 404 venue_not_found, got ${r.status} ${r.json?.code}`);
  return "same answer, so a key cannot tell a missing venue from a forbidden one";
});

console.log(failed === 0 ? "\nall steps passed" : `\n${failed} step(s) failed`);
process.exit(failed === 0 ? 0 : 1);
