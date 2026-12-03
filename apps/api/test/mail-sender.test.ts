// C112: `mailSender` says what the send path does. Each row reads the field, then sends a real confirmation with
// `fetch` stubbed and checks which key reached Resend, if any.
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { demoSandboxes, reservations, services, tables, user, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { createReservation } from "../src/lib/reservations";
import { addDays, localDateTime } from "../src/lib/time";

const INSTANCE = { key: "re_instance_secret", from: "instance@example.invalid" };
const VENUE = { key: "re_venue_secret", from: "venue@example.invalid" };
const GUEST = "guest@example.invalid";

async function wipe() {
  await db.execute(
    sql`TRUNCATE TABLE events, tombstones, idempotency_keys, table_allocations, reservations, guests, grants, api_keys, services, tables, sent_emails, demo_sandbox, venues, "user" RESTART IDENTITY CASCADE`,
  );
}

beforeAll(async () => {
  await migrateDb();
  await wipe();
});
afterAll(wipe);
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The mailer reads the instance's settings when it loads, so each instance loads its own copy. */
async function instance(env: { key: string; from: string }) {
  vi.resetModules();
  vi.stubEnv("RESEND_API_KEY", env.key);
  vi.stubEnv("RESEND_FROM_EMAIL", env.from);
  return { ...(await import("../src/lib/venue")), ...(await import("../src/lib/notifications")) };
}

let count = 0;
interface Setup {
  on?: boolean;
  venueKey?: string;
  venueFrom?: string;
  sandbox?: boolean;
}

async function makeVenue({ on = true, venueKey = "", venueFrom = "", sandbox = false }: Setup) {
  const id = `ms-${++count}`;
  await db.insert(venues).values({
    id,
    name: id,
    timezone: "Europe/Madrid",
    enabled: true,
    noticeAddress: "notice@example.invalid",
    notificationsEnabled: on,
    resendApiKey: venueKey || null,
    fromEmail: venueFrom,
  });
  await db.insert(services).values({ venueId: id, name: "dinner", openStart: "20:00", openEnd: "23:00" });
  await db.insert(tables).values({ id: `${id}-t`, venueId: id, name: "T", seats: 4 });
  if (sandbox) {
    const now = new Date();
    await db.insert(user).values({ id, name: "Owner", email: GUEST, emailVerified: true, createdAt: now, updatedAt: now });
    await db.insert(demoSandboxes).values({ userId: id, venueId: id, normalizedEmail: GUEST });
  }
  const date = addDays(localDateTime(new Date(), "Europe/Madrid").date, 20);
  const made = await createReservation(
    db,
    id,
    { date, time: "20:00", durationMinutes: 120, partySize: 2, tableIds: [`${id}-t`], guestName: "Ana", guestContact: GUEST },
    `${id}-k`,
  );
  if (!made.ok) throw new Error(`create failed: ${made.code}`);
  const [row] = await db.select({ id: reservations.id }).from(reservations).where(eq(reservations.venueId, id));
  return { id, reservationId: row!.id };
}

const BOTH = INSTANCE;
const NO_KEY = { key: "", from: INSTANCE.from };
const NO_FROM = { key: INSTANCE.key, from: "" };
const NOTHING = { key: "", from: "" };
const OWN = { venueKey: VENUE.key, venueFrom: VENUE.from };

type Sent = { key: string; from: string } | null;

const ROWS: [string, { key: string; from: string }, Setup, "venue" | "instance" | "none", Sent][] = [
  ["the venue's key and address", BOTH, OWN, "venue", VENUE],
  ["the venue's key and address, an instance with nothing", NOTHING, OWN, "venue", VENUE],
  ["nothing of its own", BOTH, {}, "instance", INSTANCE],
  ["only its own address", BOTH, { venueFrom: VENUE.from }, "instance", { key: INSTANCE.key, from: VENUE.from }],
  ["only its own address, an instance with only a key", NO_FROM, { venueFrom: VENUE.from }, "instance", { key: INSTANCE.key, from: VENUE.from }],
  ["only its own key", BOTH, { venueKey: VENUE.key }, "venue", { key: VENUE.key, from: INSTANCE.from }],
  ["only its own key, an instance with only an address", NO_KEY, { venueKey: VENUE.key }, "venue", { key: VENUE.key, from: INSTANCE.from }],
  ["only its own key, no address anywhere", NO_FROM, { venueKey: VENUE.key }, "none", null],
  ["only its own address, no key anywhere", NO_KEY, { venueFrom: VENUE.from }, "none", null],
  ["nothing anywhere", NOTHING, {}, "none", null],
  ["email off, with its own account", BOTH, { ...OWN, on: false }, "none", null],
  ["email off, on the instance's account", BOTH, { on: false }, "none", null],
  ["a demo sandbox that stored its own account", BOTH, { ...OWN, sandbox: true }, "instance", INSTANCE],
  ["a demo sandbox on an instance with nothing", NOTHING, { ...OWN, sandbox: true }, "none", null],
  ["a demo sandbox with email off", BOTH, { on: false, sandbox: true }, "none", null],
];

describe("the mail account a venue sends from (C112)", () => {
  it.each(ROWS)("%s", async (_name, env, setup, expected, sent) => {
    await db.execute(sql`TRUNCATE TABLE demo_sandbox, "user" CASCADE`);
    const engine = await instance(env);
    const v = await makeVenue(setup);
    expect((await engine.getConfig(db, v.id))!.mailSender).toBe(expected);
    const saved = await engine.setConfig(db, v.id, {});
    expect(saved.ok && saved.config.mailSender).toBe(expected);

    const posted: Sent[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { headers: Record<string, string>; body: string }) => {
      posted.push({ key: init.headers.Authorization!.replace("Bearer ", ""), from: JSON.parse(init.body).from });
      return new Response("{}", { status: 200 });
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await engine.notifyReservation(db, v.id, v.reservationId, 1, "confirmation");
    expect(posted).toEqual(sent ? [sent] : []);
  });

  it("answers the save that changes it with the new value", async () => {
    const engine = await instance(BOTH);
    const v = await makeVenue({ on: false });
    const read = async (input: Parameters<typeof engine.setConfig>[2]) => {
      const result = await engine.setConfig(db, v.id, input);
      return result.ok && result.config.mailSender;
    };
    expect(await read({ notificationsEnabled: true })).toBe("instance");
    expect(await read({ resendApiKey: VENUE.key })).toBe("venue");
    expect(await read({ resendApiKey: "" })).toBe("instance");
    expect(await read({ notificationsEnabled: false })).toBe("none");
  });

  it("is read by every role, ignored in a PUT of the whole read, and carries no key", async () => {
    const v = await makeVenue(OWN);
    const url = `/v1/venues/${v.id}/config`;
    for (const role of ["admin", "write", "read"] as const) {
      await addKey(db, `${v.id}-${role}`, `${role}-${v.id}`, [v.id], role);
      const res = await app.request(url, { headers: { apikey: `${v.id}-${role}` } });
      const text = await res.text();
      expect(res.status).toBe(200);
      expect(JSON.parse(text)).toMatchObject({ mailSender: "venue", capabilities: { reportsMailSender: true } });
      expect(text).not.toContain(VENUE.key);
    }
    const headers = { apikey: `${v.id}-admin`, "content-type": "application/json" };
    const echo = await (await app.request(url, { headers })).json();
    const saved = await app.request(url, { method: "PUT", headers, body: JSON.stringify({ ...echo, mailSender: "none" }) });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ mailSender: "venue", resendConfigured: true });
  });
});
