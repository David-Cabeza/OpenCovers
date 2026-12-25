// All a contract case knows about the server under test: its address, the public HTTP API and the variables below.
// A case imports this file and nothing from src/ (test/test-hooks.test.ts), so the same cases judge any server.
//
//   OPENCOVERS_TEST_URL          the server under test. It has no rate limit on, trusts that address as a browser origin
//                                and lets the account below create venues.
//   OPENCOVERS_TEST_ALLOW_REMOTE  `1` to run against an address that is not this machine's. Without it the kit refuses,
//                                because a run creates accounts, venues and bookings and deletes none.
//   OPENCOVERS_TEST_EMAIL        a staff account that may create venues, with OPENCOVERS_TEST_PASSWORD. Unset, the kit
//                                signs up a new one.
//   OPENCOVERS_TEST_ADMIN_KEY    an `admin` key with the `*` grant. Unset, the cases that need it are skipped.
//   OPENCOVERS_TEST_CLOCK_FILE   a file whose instant the server takes as the present while it holds one. Unset, the
//                                cases that need a clock are skipped.
//                                The server has one present, so a run with a clock takes the files one at a time.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";

export const hasClock = () => Boolean(process.env.OPENCOVERS_TEST_CLOCK_FILE);

declare module "vitest" {
  interface TaskMeta {
    needs?: string;
  }
}

/** Options for a case that cannot run without `variable`: it is skipped, and a URL run says which and why. */
const needs = (variable: string) => ({ skip: !process.env[variable], meta: { needs: variable } });
export const needsClock = needs("OPENCOVERS_TEST_CLOCK_FILE");
export const needsAdminKey = needs("OPENCOVERS_TEST_ADMIN_KEY");

/** The address of the server under test, without a trailing slash. Throws for another machine's unless it was asked for. */
export function serverUrl(): string {
  const url = process.env.OPENCOVERS_TEST_URL;
  if (!url) throw new Error("OPENCOVERS_TEST_URL is not set");
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  const here =
    host === "localhost" ||
    host === "::1" ||
    /^127(\.\d+){3}$/.test(host) ||
    Object.values(networkInterfaces()).some((addresses) => addresses?.some(({ address }) => address === host));
  if (!here && process.env.OPENCOVERS_TEST_ALLOW_REMOTE !== "1") {
    throw new Error(
      `OPENCOVERS_TEST_URL points at ${host}, which is not this machine. The contract cases create accounts, venues and bookings there and delete none. Set OPENCOVERS_TEST_ALLOW_REMOTE=1 to run them anyway.`,
    );
  }
  return url.replace(/\/$/, "");
}

// Refuses as it loads, before any case has made anything.
if (process.env.OPENCOVERS_TEST_URL) serverUrl();

export interface Reply<T = any> {
  status: number;
  body: T;
  /** Not every header: `Date` would make two equal replies differ. */
  headers: { allowOrigin: string | null; cacheControl: string | null };
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  key?: string;
  idempotencyKey?: string;
  headers?: Record<string, string>;
}

/** One request to the API. A write gets a fresh Idempotency-Key unless the caller names one. */
export async function request<T = any>(path: string, options: RequestOptions = {}): Promise<Reply<T>> {
  const url = serverUrl();
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  const res = await fetch(url + path, {
    // A redirect could lead off this machine, past the refusal in serverUrl, and take the key with it.
    redirect: "error",
    method,
    headers: {
      ...(options.key ? { apikey: options.key } : {}),
      ...(options.body === undefined ? {} : { "content-type": "application/json" }),
      ...(method === "GET" ? {} : { "Idempotency-Key": options.idempotencyKey ?? randomUUID() }),
      ...options.headers,
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: the case that reads it will say what came.
  }
  const headers = { allowOrigin: res.headers.get("access-control-allow-origin"), cacheControl: res.headers.get("cache-control") };
  return { status: res.status, body: body as T, headers };
}

async function expectOk(path: string, options: RequestOptions): Promise<any> {
  const reply = await request(path, options);
  if (reply.status >= 300) throw new Error(`setup: ${options.method ?? "POST"} ${path} answered ${reply.status} ${JSON.stringify(reply.body)}`);
  return reply.body;
}

async function signIn(): Promise<Record<string, string>> {
  const url = serverUrl();
  const given = process.env.OPENCOVERS_TEST_EMAIL;
  const account = given
    ? { email: given, password: process.env.OPENCOVERS_TEST_PASSWORD }
    : { email: `kit-${randomUUID()}@example.com`, password: randomUUID(), name: "Conformance kit" };
  const res = await fetch(`${url}/api/auth/sign-${given ? "in" : "up"}/email`, {
    method: "POST",
    redirect: "error",
    headers: { "content-type": "application/json", origin: new URL(url).origin },
    body: JSON.stringify(account),
  });
  if (!res.ok) throw new Error(`setup: the staff account was refused: ${res.status} ${await res.text()}`);
  return { cookie: res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") };
}

let session: Promise<Record<string, string>> | undefined;
const staff = () => (session ??= signIn());

/** One request on the staff session, for a route outside `/v1/venues/{venueId}`. */
export const asStaff = async <T = any>(path: string, options: RequestOptions = {}) =>
  request<T>(path, { ...options, headers: { ...(await staff()), ...options.headers } });

/** Freezes the server's present at `instant`, until `resetClock`. */
export async function setClock(instant: string): Promise<void> {
  // The account is made first: a session signed in at a past instant has expired by the real one.
  await staff();
  writeFileSync(process.env.OPENCOVERS_TEST_CLOCK_FILE!, new Date(instant).toISOString());
}

export function resetClock(): void {
  if (hasClock()) writeFileSync(process.env.OPENCOVERS_TEST_CLOCK_FILE!, "");
}

/** The calendar date `days` after today in `timezone`. For a case that only needs its day to be in the future. */
export function daysAhead(days: number, timezone = "Europe/Madrid"): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(Date.now() + days * 86_400_000);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The first date at least `days` ahead that falls on `isoWeekday` (1 is Monday, 7 Sunday). */
export function weekdayAhead(isoWeekday: number, days: number): string {
  let date = daysAhead(days);
  while ((new Date(`${date}T00:00:00Z`).getUTCDay() || 7) !== isoWeekday) date = addDays(date, 1);
  return date;
}

/** The next Sunday, over a week ahead, on which Europe moves its clocks: the last one of March or of October. */
export function nextClockChange(month: "march" | "october"): string {
  const lastSunday = (year: number) => {
    const end = `${year}-${month === "march" ? "03" : "10"}-31`;
    return addDays(end, -new Date(`${end}T00:00:00Z`).getUTCDay());
  };
  const year = Number(daysAhead(0).slice(0, 4));
  return lastSunday(year) > daysAhead(7) ? lastSunday(year) : lastSunday(year + 1);
}

/** `date` and `time` on the wall clock of `timezone`, with its offset, for `setClock`. Not for a skipped or repeated hour. */
export function instantAt(date: string, time: string, timezone = "Europe/Madrid"): string {
  const offset = new Intl.DateTimeFormat("en-US", { timeZone: timezone, timeZoneName: "longOffset" })
    .formatToParts(new Date(`${date}T${time}:00Z`))
    .find((part) => part.type === "timeZoneName")!
    .value.slice(3);
  return `${date}T${time}:00${offset || "+00:00"}`;
}

export interface VenueSpec {
  timezone?: string;
  services: { name: string; openStart: string; openEnd: string }[];
  tables: { id: string; name: string; seats: number; zone?: string }[];
  /** `PUT /config`, on top of an enabled venue. */
  config?: Record<string, unknown>;
}

export type Venue = Awaited<ReturnType<typeof newVenue>>;

/** A venue of its own, set up through the API as its admin, with a `read` key and a `write` key. */
export async function newVenue(spec: VenueSpec) {
  const headers = await staff();
  const { venue } = await expectOk("/v1/venues", { headers, body: { name: "Kit venue", timezone: spec.timezone ?? "Europe/Madrid" } });
  const path = `/v1/venues/${venue.id}`;
  const configure = (config: Record<string, unknown>) => expectOk(`${path}/config`, { headers, method: "PUT", body: config });
  const addKey = async (principal: string, role: "read" | "write") => {
    const key = randomUUID();
    await expectOk(`${path}/keys`, { headers, body: { key, principal, role } });
    return key;
  };
  await configure({ enabled: true, noticeAddress: "bookings@example.com", ...spec.config });
  for (const service of spec.services) await expectOk(`${path}/services`, { headers, body: service });
  for (const table of spec.tables) await expectOk(`${path}/tables`, { headers, body: table });
  const read = await addKey("reader", "read");
  const write = await addKey("writer", "write");

  return {
    id: venue.id as string,
    read,
    write,
    configure,
    addKey,
    /** One request as the venue's admin, on the staff session: nothing is checked, so a case can assert a refusal. */
    asAdmin: <T = any>(route: string, options: RequestOptions = {}) => asStaff<T>(path + route, options),
    /** An `admin` key of this venue. Only the instance's first key can make it, so a case that asks needs `hasAdminKey`. */
    adminKey: async () => {
      const key = randomUUID();
      await expectOk("/v1/auth/keys", { key: process.env.OPENCOVERS_TEST_ADMIN_KEY, body: { key, principal: "boss", role: "admin", venues: [venue.id] } });
      return key;
    },
    get: <T = any>(route: string, key = read) => request<T>(path + route, { key }),
    post: <T = any>(route: string, body: unknown, options: RequestOptions = {}) =>
      request<T>(path + route, { key: write, method: "POST", body, ...options }),
  };
}
