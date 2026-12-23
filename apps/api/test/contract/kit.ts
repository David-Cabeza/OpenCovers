// All a contract case knows about the server under test: its address, the public HTTP API and the variables below.
// A case imports this file and nothing from src/ (test/test-hooks.test.ts), so the same cases judge any server.
//
//   OPENCOVERS_TEST_URL          the server under test. It has no rate limit on, trusts that address as a browser origin
//                                and lets the account below create venues.
//   OPENCOVERS_TEST_EMAIL        a staff account that may create venues, with OPENCOVERS_TEST_PASSWORD. Unset, the kit
//                                signs up a new one.
//   OPENCOVERS_TEST_ADMIN_KEY    an `admin` key with the `*` grant. Unset, the cases that need it are skipped.
//   OPENCOVERS_TEST_CLOCK_FILE   a file whose instant the server takes as the present while it holds one. Unset, the
//                                cases that need a clock are skipped.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";

export const hasClock = () => Boolean(process.env.OPENCOVERS_TEST_CLOCK_FILE);
export const hasAdminKey = () => Boolean(process.env.OPENCOVERS_TEST_ADMIN_KEY);

export interface Reply<T = any> {
  status: number;
  body: T;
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
  const url = process.env.OPENCOVERS_TEST_URL;
  if (!url) throw new Error("OPENCOVERS_TEST_URL is not set");
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  const res = await fetch(url.replace(/\/$/, "") + path, {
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
  return { status: res.status, body: body as T };
}

async function expectOk(path: string, options: RequestOptions): Promise<any> {
  const reply = await request(path, options);
  if (reply.status >= 300) throw new Error(`setup: ${options.method ?? "POST"} ${path} answered ${reply.status} ${JSON.stringify(reply.body)}`);
  return reply.body;
}

async function signIn(): Promise<Record<string, string>> {
  const url = process.env.OPENCOVERS_TEST_URL!.replace(/\/$/, "");
  const given = process.env.OPENCOVERS_TEST_EMAIL;
  const account = given
    ? { email: given, password: process.env.OPENCOVERS_TEST_PASSWORD }
    : { email: `kit-${randomUUID()}@example.com`, password: randomUUID(), name: "Conformance kit" };
  const res = await fetch(`${url}/api/auth/sign-${given ? "in" : "up"}/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: new URL(url).origin },
    body: JSON.stringify(account),
  });
  if (!res.ok) throw new Error(`setup: the staff account was refused: ${res.status} ${await res.text()}`);
  return { cookie: res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") };
}

let session: Promise<Record<string, string>> | undefined;
const staff = () => (session ??= signIn());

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
    get: <T = any>(route: string, key = read) => request<T>(path + route, { key }),
    post: <T = any>(route: string, body: unknown, options: RequestOptions = {}) =>
      request<T>(path + route, { key: write, method: "POST", body, ...options }),
  };
}
