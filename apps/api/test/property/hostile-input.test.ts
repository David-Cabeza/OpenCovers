// Property 5 (plan 4.5): for any body, query string and header on any route of the API, the answer is never a 5xx, and
// an answer that is a 4xx leaves the database as it found it.
//
// Kills B130 (a bad body gave a 500), B080 (unknown or duplicate table ids), B018 (`blockedDates: 2026-13-01` threw a
// RangeError) and B222 (service times and slot interval unvalidated). B230 is the MCP server's (apps/mcp) and has no
// route here.
//
// The route list is the contract's: every operation in docs/contract/openapi.yaml, one test each. A route the app
// serves under /v1 that is not in the contract fails the file, so a new route is covered the moment it is documented
// (and test/contract-routes.test.ts fails until it is). Each route is sampled a few times with the fixed seed; the
// nightly job raises PROPERTY_RUNS. Callers are of the right kind (admin, write and read keys, and an admin session),
// so the validation of each route is reached and not only its 401.
import { readFileSync } from "node:fs";
import path from "node:path";
import fc from "fast-check";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../../src/app";
import { db } from "../../src/db/client";
import { migrateDb } from "../../src/db/migrate";
import { guests, reservations, services, tables, user, venues } from "../../src/db/schema";
import { addKey } from "../../src/lib/api-keys";
import { auth } from "../../src/lib/auth";
import { addMembership } from "../../src/lib/memberships";
import { addDays, localDateTime } from "../../src/lib/time";
import { SEED, runsOf } from "./config";

const VENUE = "hostile";
const KEYS = { admin: "hostile-admin", write: "hostile-write", read: "hostile-read" } as const;
const CLEAR = sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, guest_blocklist, grants, api_keys, services, tables, venue_online_booking, invitations, venue_memberships, account, session, verification, "user", venues RESTART IDENTITY CASCADE`;
// Between resets the staff account stays: only the venue and what hangs from it is rebuilt.
const RESET = sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, guest_blocklist, grants, api_keys, services, tables, venue_online_booking, invitations, venue_memberships, venues RESTART IDENTITY CASCADE`;
const RUNS_PER_ROUTE = 3;

// ---- the routes, from the contract --------------------------------------------------------------------------------

type Route = { method: string; template: string; label: string };

function contractRoutes(): Route[] {
  const file = path.resolve(import.meta.dirname, "../../../../docs/contract/openapi.yaml");
  // No YAML parser is a dependency of the API package (see contract-routes.test.ts): a path is a 2-space key under
  // `paths:`, a method a 4-space key under it. `/w/*` and `/r*` are widget pages outside /v1.
  const routes: Route[] = [];
  let inPaths = false;
  let current: string | null = null;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (/^\S/.test(line)) inPaths = line.startsWith("paths:");
    if (!inPaths) continue;
    const p = /^ {2}(\/\S*):\s*$/.exec(line);
    if (p) {
      current = p[1]!;
      continue;
    }
    const m = /^ {4}(get|put|post|delete|patch):\s*$/.exec(line);
    if (m && current && !/^\/(w|r)(\/|$)/.test(current)) {
      const method = m[1]!.toUpperCase();
      routes.push({ method, template: `/v1${current}`, label: `${method} /v1${current}` });
    }
  }
  return routes;
}

/** `encodeURIComponent` throws on a lone surrogate; the client that sent one would have had it replaced. */
const enc = (s: string) => encodeURIComponent(s.toWellFormed());
const shape = (template: string) => template.replace(/:[A-Za-z0-9_]+|\{[^}]+\}/g, "{}");
const ROUTES = contractRoutes();

// ---- state ----------------------------------------------------------------------------------------------------------

type Seed = { reservationId: string; guestId: string; bookingKey: string; cookie: string };
let seeded: Seed;
let fingerprintSql: string;

async function clear() {
  await db.execute(CLEAR);
}

let account: { id: string; cookie: string } | undefined;

/** The venue and its rows. The staff account is made once (its password hash is slow) and kept across resets. */
async function seed0(): Promise<Seed> {
  await db.execute(account ? RESET : CLEAR);
  await db.insert(venues).values({ enabled: true, id: VENUE, name: "Casa Hostile", timezone: "Europe/Madrid" });
  await db.insert(services).values({ venueId: VENUE, name: "dinner", openStart: "20:00", openEnd: "23:00" });
  await db.insert(tables).values(["1", "2", "3"].map((id) => ({ id, venueId: VENUE, name: id, seats: 4 })));
  for (const [role, key] of Object.entries(KEYS)) await addKey(db, key, `hostile-${role}`, [VENUE], role as "admin");

  if (!account) {
    const signed = await auth.api.signUpEmail({
      body: { name: "Staff", email: `staff-${crypto.randomUUID()}@example.com`, password: "password123" },
      asResponse: true,
    });
    const cookie = signed.headers.get("set-cookie");
    if (!signed.ok || !cookie) throw new Error(`sign-up refused: ${await signed.text()}`);
    const [row] = await db.select({ id: user.id }).from(user).limit(1);
    account = { id: row!.id, cookie: cookie.split(";")[0]! };
  }
  await addMembership(db, account.id, VENUE, "admin");

  const admin = { apikey: KEYS.admin, "content-type": "application/json" };
  const enabled = await app.request(`/v1/venues/${VENUE}/online-booking`, {
    method: "PUT",
    headers: admin,
    body: JSON.stringify({ enabled: true, privacyNoticeUrl: "https://casa.example.com/privacy" }),
  });
  if (enabled.status !== 200) throw new Error(`online booking: ${await enabled.text()}`);
  const bookingKey = (await enabled.json()).bookingKey as string;

  const date = addDays(localDateTime(new Date(), "Europe/Madrid").date, 5);
  const booked = await app.request(`/v1/venues/${VENUE}/reservations`, {
    method: "POST",
    headers: { ...admin, "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({ date, time: "21:00", partySize: 2, guest: { name: "Ana Soto", contact: "ana@example.com" } }),
  });
  if (booked.status !== 200 && booked.status !== 201) throw new Error(`reservation: ${await booked.text()}`);
  const [reservation] = await db.select({ id: reservations.id }).from(reservations).limit(1);
  const [guest] = await db.select({ id: guests.id }).from(guests).limit(1);
  return { reservationId: reservation!.id, guestId: guest!.id, bookingKey, cookie: account.cookie };
}

/** One row per table: its name, row count and a hash of every row. The tables are small, so this is one cheap query. */
async function fingerprint(): Promise<string> {
  const rows = (await db.execute(sql.raw(fingerprintSql))).rows as { t: string; n: string; h: string | null }[];
  return rows.map((r) => `${r.t}:${r.n}:${r.h}`).join("\n");
}

beforeAll(async () => {
  await migrateDb();
  const names = (await db.execute(sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE '\\_\\_%' ESCAPE '\\' ORDER BY 1`)).rows as { tablename: string }[];
  fingerprintSql = names
    .map(({ tablename: t }) => `SELECT '${t}' AS t, count(*)::text AS n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM "${t}" x`)
    .join(" UNION ALL ");
  seeded = await seed0();
});
afterAll(clear);

// ---- generators -------------------------------------------------------------------------------------------------------

/** Field names the API reads, so a body is plausible enough to get past the first check and into the next. */
const FIELDS = [
  "date", "time", "partySize", "guest", "name", "contact", "tables", "version", "status", "notes", "tags", "service",
  "seats", "id", "venueId", "timezone", "blockedDates", "services", "openStart", "openEnd", "slotIntervalMinutes",
  "overbookingCeiling", "maxActivePerGuestPerDay", "role", "email", "token", "enabled", "challenge", "solution",
  "guestId", "intoGuestId", "principal", "url", "events", "label", "keys", "x", "y", "width", "height", "kind",
  "maxPartySize", "minPartySize", "days", "dateStart", "dateEnd", "from", "to", "limit", "cursor", "lang", "q",
] as const;

const WORDS = [
  "", " ", "0", "-1", "1e999", "-0", "NaN", "Infinity", "null", "undefined", "true", "[]", "{}", "__proto__",
  "constructor", "2026-13-01", "2026-02-30", "0000-00-00", "99999-01-01", "24:00", "25:99", "9".repeat(400),
  "a".repeat(5000), "../keys", "id#/x", "%2e%2e", "%00", "\u0000", "\ud800", "‮", "\u{1F4A9}", "é".repeat(200),
  "'; DROP TABLE reservations; --", "<script>alert(1)</script>", "Europe/Atlantis", "UTC+1x",
  "\\", "\n", "\r\n", "%", "%zz", "&=&", "[]=1", "a[b][c]=d",
];
const word = fc.oneof(fc.constantFrom(...WORDS), fc.string({ unit: "binary", maxLength: 40 }), fc.string({ unit: "grapheme", maxLength: 40 }));

const hugeNumber = fc.constantFrom(
  1e308, -1e308, 1.7976931348623157e308, 5e-324, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 2,
  2 ** 31, 2 ** 31 - 1, -(2 ** 31), 2 ** 32, 2 ** 53, 0.1, -0, 1e21, 1e-7, 123456789012345678901234567890,
);
const scalar: fc.Arbitrary<unknown> = fc.oneof(
  word, hugeNumber, fc.integer(), fc.double({ noNaN: false }), fc.boolean(), fc.constant(null),
);
const nested = (depth: number): unknown => (depth === 0 ? "x" : { a: nested(depth - 1), b: [nested(depth - 1 > 20 ? 20 : depth - 1)] });
const value: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 5, arbitrary: scalar },
  { weight: 3, arbitrary: fc.anything({ maxDepth: 3, maxKeys: 4 }) },
  { weight: 2, arbitrary: fc.array(scalar, { maxLength: 6 }) },
  { weight: 1, arbitrary: fc.constantFrom(nested(8), Array.from({ length: 300 }, (_, i) => i), Array.from({ length: 80 }, () => word)) },
);

const DATEISH = ["2026-13-01", "2026-02-30", "2026-00-10", "2026-12-00", "0000-01-01", "9999-12-31", "10000-01-01", "2026-1-1", "2026-12-32", "-001-01-01", "2026-12-15T00:00:00Z", "２０２６-12-15", "2027-02-29", "2024-02-29"];
const TIMEISH = ["24:00", "25:99", "23:60", "-1:00", "1:5", "12:00:00", "00:00", "23:59", "９:00", "12h", "24:01"];
const INTISH = [0, 1, -1, 2, 1440, 1441, 100000, 2 ** 31, 2 ** 53, 1e21, 1.5, 0.1, -0, 5e-324];
const ints = fc.constantFrom<unknown>(...INTISH, "5", "0", "1e3", null, true, [], {});
const dateish = fc.constantFrom<unknown>(...DATEISH, "", null, 20261215, ["2026-12-15"]);
const timeish = fc.constantFrom<unknown>(...TIMEISH, "", null, 2100, ["21:00"]);
const ids = fc.array(fc.constantFrom<unknown>("1", "2", "3", "9", "", "1", "__proto__", 1, null, ["1"]), { maxLength: 6 });
const serviceObj = fc.record({ name: fc.constantFrom<unknown>("dinner", "", "x".repeat(200), 1, null), openStart: timeish, openEnd: timeish, slotIntervalMinutes: ints, days: fc.array(ints, { maxLength: 8 }), maxPartySize: ints, minPartySize: ints }, { requiredKeys: [] });
const rangeish = fc.oneof(dateish, fc.record({ from: dateish, to: dateish }, { requiredKeys: [] }));
/** What each field is for, so a body reaches the check that field has and not only the type check in front of it. */
const FIELD_VALUES: Record<string, fc.Arbitrary<unknown>> = {
  date: dateish, dateStart: dateish, dateEnd: dateish, night: dateish, from: dateish, to: dateish,
  time: timeish, openStart: timeish, openEnd: timeish,
  partySize: ints, seats: ints, version: ints, limit: ints, slotIntervalMinutes: ints, overbookingCeiling: ints,
  maxActivePerGuestPerDay: ints, maxPartySize: ints, minPartySize: ints, width: ints, height: ints, x: ints, y: ints,
  tables: ids, tags: fc.array(word, { maxLength: 30 }), blockedDates: fc.array(rangeish, { maxLength: 10 }),
  services: fc.array(serviceObj, { maxLength: 4 }), days: fc.array(ints, { maxLength: 9 }),
  status: fc.constantFrom<unknown>("confirmed", "seated", "attended", "no_show", "cancelled", "pending", "x", "", null, 1),
  enabled: fc.constantFrom<unknown>(true, false, [], {}, 0, 1, "true", null),
  timezone: fc.constantFrom<unknown>("Europe/Madrid", "UTC", ...["Europe/Atlantis", "", "UTC+1x", "Madrid"], null, 1),
  guest: fc.record({ name: word, contact: word, email: word, phone: word, language: word, notes: word }, { requiredKeys: [] }),
};

/** An object of known field names with hostile values, now and then with a nested object in the same shape. */
const objectOf = (inner: fc.Arbitrary<unknown>): fc.Arbitrary<Record<string, unknown>> =>
  fc.dictionary(fc.oneof({ weight: 6, arbitrary: fc.constantFrom(...FIELDS) }, { weight: 1, arbitrary: word }), inner, { maxKeys: 8 });
/** Like `objectOf`, but a known field takes a value made for it three times in four. */
const fieldwise: fc.Arbitrary<Record<string, unknown>> = fc
  .array(fc.constantFrom(...FIELDS), { maxLength: 7 })
  .chain((names) =>
    fc.tuple(...names.map((n) => fc.oneof({ weight: 3, arbitrary: FIELD_VALUES[n] ?? value }, { weight: 1, arbitrary: value }))).map((vals) => Object.fromEntries(names.map((n, i) => [n, vals[i]]))),
  );
const plausible: fc.Arbitrary<unknown> = fc.letrec((tie) => ({
  v: fc.oneof({ weight: 3, arbitrary: value }, { weight: 1, arbitrary: objectOf(tie("v")) }, { weight: 1, arbitrary: fc.array(tie("v"), { maxLength: 3 }) }),
})).v;

const deep = (n: number) => `${"[".repeat(n)}${"]".repeat(n)}`;
const deepObject = (n: number) => `${'{"a":'.repeat(n)}1${"}".repeat(n)}`;

/** A body as the bytes on the wire: JSON of a hostile value, or text that is not JSON at all, or nothing. */
const bodyArb: fc.Arbitrary<string | undefined> = fc.oneof(
  { weight: 6, arbitrary: fieldwise.map((o) => JSON.stringify(o)) },
  { weight: 3, arbitrary: objectOf(plausible).map((o) => JSON.stringify(o)) },
  { weight: 3, arbitrary: plausible.map((v) => JSON.stringify(v) ?? "null") },
  { weight: 1, arbitrary: fc.constantFrom("", "{", "}", "null", "[]", "1", '"x"', "true", "NaN", '{"a":}', "{'a':1}", '{"a":1,"a":2}', "\u0000", "﻿{}", '{"__proto__":{"x":1}}', '{"a":1e999}', '{"a":"\\ud800"}', '{"a":[]}'.repeat(3)) },
  { weight: 1, arbitrary: fc.integer({ min: 100, max: 4000 }).chain((n) => fc.constantFrom(deep(n), deepObject(n))) },
  { weight: 1, arbitrary: fc.constantFrom(JSON.stringify({ note: "z".repeat(300_000) }), JSON.stringify({ tables: Array.from({ length: 20_000 }, (_, i) => String(i)) })) },
  { weight: 1, arbitrary: fc.constant(undefined) },
);

const CONTENT_TYPES = ["application/json", "application/json", "application/json", "application/json; charset=utf-16", "text/plain", "application/x-www-form-urlencoded", "multipart/form-data", "multipart/form-data; boundary=", "application/octet-stream", "", "application/json;;;", "APPLICATION/JSON"];

/** A header value `Headers` accepts: printable Latin-1 without leading or trailing space. */
const headerValue = fc
  .oneof(fc.constantFrom(...WORDS), fc.string({ unit: fc.integer({ min: 0x20, max: 0xff }).map((c) => String.fromCharCode(c)), maxLength: 300 }))
  .map((s) => s.replace(/[^\x20-\x7e\xa0-\xff]/g, "?").trim());
const HEADER_NAMES = ["Idempotency-Key", "Idempotency-Key", "Origin", "Referer", "Accept-Language", "X-Forwarded-For", "X-Opencovers-Channel", "Authorization", "If-Match", "X-Self-Service-Token", "Content-Length", "User-Agent", "Host", "Cookie"];
const headersArb = fc.array(fc.tuple(fc.constantFrom(...HEADER_NAMES), headerValue), { maxLength: 4 });

const QUERY_KEYS = ["date", "dateStart", "dateEnd", "night", "nightStart", "nightEnd", "from", "to", "limit", "cursor", "lang", "partySize", "time", "q", "status", "service", "zone", "days", "reservationId", "contact", "name", "token", "guestId", "since", "after", "type", "channel"];
const asText = (v: unknown) => (typeof v === "string" ? v : (JSON.stringify(v) ?? "null"));
const queryPair = fc.oneof({ weight: 5, arbitrary: fc.constantFrom(...QUERY_KEYS) }, { weight: 1, arbitrary: word }).chain((k) =>
  fc.tuple(fc.constant(k), fc.oneof({ weight: 3, arbitrary: (Object.hasOwn(FIELD_VALUES, k) ? FIELD_VALUES[k]! : word).map(asText) }, { weight: 1, arbitrary: word }, { weight: 1, arbitrary: hugeNumber.map(String) })),
);
const queryArb = fc.array(queryPair, { maxLength: 6 }).map((pairs) => pairs.map(([k, v]) => `${enc(k)}=${enc(v)}`).join("&"));
const rawQuery = fc.constantFrom("%", "%zz", "&&&", "=", "a=%ff", "date=2026-12-01&date=2026-12-02", "limit=1&limit=x", "[]=1");

const CALLERS = ["admin", "admin", "admin", "admin", "admin", "write", "read", "session", "session", "wrong-key", "none"] as const;

const requestArb = fc.record({
  caller: fc.constantFrom(...CALLERS),
  params: fc.array(fc.oneof({ weight: 7, arbitrary: fc.constant(undefined) }, { weight: 2, arbitrary: word }), { minLength: 6, maxLength: 6 }),
  body: bodyArb,
  contentType: fc.constantFrom(...CONTENT_TYPES),
  query: fc.oneof({ weight: 5, arbitrary: queryArb }, { weight: 1, arbitrary: rawQuery }, { weight: 3, arbitrary: fc.constant("") }),
  headers: headersArb,
});

type Req = fc.ValueOf<typeof requestArb>;

// ---- the property -------------------------------------------------------------------------------------------------------

/**
 * Findings: a request that answers 5xx on main today. The fuzz skips what `skip` matches, so it keeps looking for other
 * bugs on the same route, and `repro` stays as an `it.fails`: when someone fixes the bug that test starts to pass, fails,
 * and the entry has to go. Each is for David to decide (contract first); none is fixed in the pull request that adds this.
 */
const KNOWN: { finding: string; route: string; repro: { body?: unknown; params?: string[] }; skip: (route: Route, r: Req) => boolean }[] = [
  {
    route: "PUT /v1/venues/{venueId}/config",
    finding: "`enabled` that is not a boolean reaches the database and answers 500 instead of invalid_request",
    repro: { body: { enabled: [] } },
    skip: (route, r) => {
      if (route.label !== "PUT /v1/venues/{venueId}/config") return false;
      try {
        const parsed = JSON.parse(r.body ?? "");
        return parsed !== null && typeof parsed === "object" && "enabled" in parsed && typeof parsed.enabled !== "boolean" && parsed.enabled !== undefined;
      } catch {
        return false;
      }
    },
  },
  {
    route: "GET /v1/venues/{venueId}/services",
    finding: "a path parameter with a NUL byte (`%00`: venue, table, guest, webhook and floor item ids) reaches PostgreSQL, which refuses it, and answers 500 instead of 404",
    repro: { params: ["\u0000"] },
    skip: (_route, r) => r.params.some((p) => p?.includes("\u0000")),
  },
];

/**
 * Requests every route gets before the random ones: each date-like and time-like parameter, in the query and in the
 * body, set to an impossible calendar value or clock time. The random runs are few and this is where the known bugs
 * of this kind were (B018), so they are written down and not left to chance.
 */
function edges(index: number): Req[] {
  // A body that is valid but for a NUL byte in each text field, which PostgreSQL cannot store (the check is in staff-writes.ts).
  const nul = "a\u0000b";
  const valid = { date: addDays(localDateTime(new Date(), "Europe/Madrid").date, 5), time: "21:00", partySize: 2 };
  const nulBodies = [
    { ...valid, guest: { name: nul, contact: "ana@example.com" } },
    { ...valid, guest: { name: "Ana", contact: nul } },
    { ...valid, zone: nul },
    { ...valid, tables: ["1", nul] },
    { ...valid, commentary: nul },
    { zone: nul, version: 1 },
    { tables: [nul], version: 1 },
  ].map((b) => ({ caller: "admin", params: [], body: JSON.stringify(b), contentType: "application/json", query: "", headers: [] }) satisfies Req);
  return [...nulBodies, ...[0, 1, 2].map((i) => {
    const date = DATEISH[(index * 3 + i) % DATEISH.length]!;
    const time = TIMEISH[(index * 3 + i) % TIMEISH.length]!;
    const dateKeys = ["date", "dateStart", "dateEnd", "night", "nightStart", "nightEnd", "from", "to", "days"];
    const query = [...dateKeys.map((k) => `${k}=${enc(date)}`), `time=${enc(time)}`, "limit=1e999", "partySize=-1"].join("&");
    const body = JSON.stringify({ date, dateStart: date, dateEnd: date, night: date, time, partySize: 2 ** 53, blockedDates: [date, { from: date, to: date }], openStart: time, openEnd: time, slotIntervalMinutes: [0, 1441, 1.5][i], services: [{ name: "x", openStart: time, openEnd: time, slotIntervalMinutes: [0, 99999, -1][i] }], tables: ["1", "1"] });
    return { caller: "admin", params: [], body, contentType: "application/json", query, headers: [] } satisfies Req;
  })];
}

function pathOf(route: Route, params: (string | undefined)[], s: Seed): string {
  let i = 0;
  const real: Record<string, string> = { venueId: VENUE, reservationId: s.reservationId, bookingKey: s.bookingKey, guestId: s.guestId };
  return route.template.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const pick = params[i++ % params.length];
    // Mostly the real venue, booking key and reservation, so the request gets past the lookup; sometimes a hostile
    // value, which has to answer not found and not a 5xx.
    if (pick === undefined) return enc(real[name] ?? (name === "venueId" ? VENUE : crypto.randomUUID()));
    return enc(pick);
  });
}


async function send(route: Route, r: Req): Promise<{ status: number; text: string; url: string }> {
  const url = `${pathOf(route, r.params, seeded)}${r.query === "" ? "" : `?${r.query}`}`;
  const headers = new Headers();
  if (r.caller === "admin" || r.caller === "write" || r.caller === "read") headers.set("apikey", KEYS[r.caller]);
  if (r.caller === "wrong-key") headers.set("apikey", "no-such-key");
  if (r.caller === "session") headers.set("cookie", seeded.cookie);
  if (r.contentType !== "") headers.set("content-type", r.contentType);
  if (!["GET", "DELETE"].includes(route.method) || r.body !== undefined) headers.set("Idempotency-Key", crypto.randomUUID());
  for (const [name, v] of r.headers) {
    try {
      headers.set(name, v);
    } catch {}
  }
  headers.delete("content-length");
  headers.delete("host");
  const hasBody = route.method !== "GET" && r.body !== undefined;
  const res = await app.request(url, { method: route.method, headers, body: hasBody ? r.body : undefined });
  return { status: res.status, text: (await res.text()).slice(0, 300), url };
}

function summary(r: Req): string {
  return JSON.stringify({ caller: r.caller, contentType: r.contentType, headers: r.headers, body: r.body && r.body.length > 300 ? `${r.body.slice(0, 300)}... (${r.body.length} bytes)` : r.body });
}

describe("hostile input never makes a 5xx (property 5)", () => {
  it("covers every operation of the contract, and every /v1 route the app serves is one of them", () => {
    expect(ROUTES.length).toBeGreaterThan(50);
    const listed = new Set(ROUTES.map((r) => `${r.method} ${shape(r.template)}`));
    const served = app.routes.filter((r) => /^(GET|PUT|POST|DELETE|PATCH)$/.test(r.method) && r.path.startsWith("/v1/")).map((r) => `${r.method} ${shape(r.path)}`);
    expect(served.filter((r) => !listed.has(r)), "served but not in docs/contract/openapi.yaml, so not fuzzed").toEqual([]);
  });

  describe.each(ROUTES.map((r) => [r.label, r] as const))("%s", (label, route) => {
    const body = async () => {
      // Its own seed per route, or every route would draw the same callers and the same bodies.
      const seed = SEED + ROUTES.indexOf(route) * 7919;
      // The state after one request is the state before the next, unless a success changed it.
      let lastPrint: string | undefined;
      const details = await fc.check(
        fc.asyncProperty(requestArb, async (r) => {
          if (KNOWN.some((k) => k.skip(route, r))) return;
          const before = (lastPrint ??= await fingerprint());
          const { status, text, url } = await send(route, r);
          const where = `${route.method} ${url}\n${summary(r)}\n-> ${status} ${text}`;
          if (status >= 500) throw new Error(`5xx answer\n${where}`);
          if (status >= 400) {
            const after = await fingerprint();
            lastPrint = after;
            if (after !== before) throw new Error(`a ${status} changed the database\n${where}\n${before.split("\n").filter((l, i) => l !== after.split("\n")[i]).join("\n")}`);
          } else {
            // A success may write, and may remove the key that signs the next request: start again.
            const changed = (await fingerprint()) !== before;
            if (changed) seeded = await seed0();
            lastPrint = changed ? undefined : before;
          }
        }),
        { numRuns: runsOf(RUNS_PER_ROUTE), seed, examples: edges(ROUTES.indexOf(route)).map((r) => [r] as [Req]) },
      );
      if (details.failed) {
        console.error(`property failed on ${label}: replay with { seed: ${details.seed}, path: "${details.counterexamplePath}" }`);
        throw new Error(`${fc.defaultReportMessage(details)}\n\nFailure: ${String((details.errorInstance as Error | null)?.message ?? details.errorInstance)}`);
      }
    };
    it("answers 4xx or 2xx and a 4xx writes nothing", body);
    for (const k of KNOWN.filter((k) => k.route === label)) {
      it.fails(`known issue: ${k.finding}`, async () => {
        const body = k.repro.body === undefined ? undefined : JSON.stringify(k.repro.body);
        const res = await send(route, { caller: "admin", params: k.repro.params ?? [], body, contentType: "application/json", query: "", headers: [] });
        expect(res.status).toBeLessThan(500);
      });
    }
  });
});
