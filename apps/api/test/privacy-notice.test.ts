// C109 and C110: online booking needs the venue's privacy notice, and the public config says who the controller is.
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { services, user, venueMemberships, venueOnlineBooking, venues } from "../src/db/schema";
import { provisionSandbox } from "../src/demo/provision";
import { DEMO_TEMPLATE } from "../src/demo/template";
import { addKey } from "../src/lib/api-keys";

const NOTICE_URL = "https://casa.example.com/privacidad";
const NOTICE_ADDRESS = "avisos@example.invalid";
const REQUIRED = { code: "privacy_notice_required", message: "privacy_notice_required", retryable: false };

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE demo_sandbox, "user", venue_memberships, events, tombstones, idempotency_keys, table_allocations, reservations, guests, grants, api_keys, services, tables, venue_online_booking, venues RESTART IDENTITY CASCADE`,
  );
});

interface Venue {
  id: string;
  name: string;
  admin: string;
}

let count = 0;
async function makeVenue(columns: Partial<typeof venues.$inferInsert> = {}): Promise<Venue> {
  count += 1;
  const id = `notice-${count}`;
  const name = `Casa ${count}`;
  await db.insert(venues).values({ enabled: true, id, name, timezone: "Europe/Madrid", ...columns });
  await db.insert(services).values({ venueId: id, name: "dinner", openStart: "20:00", openEnd: "23:00" });
  await addKey(db, `${id}-admin`, `admin-${id}`, [id], "admin");
  return { id, name, admin: `${id}-admin` };
}

const send = (v: Venue, method: string, path: string, body?: unknown) =>
  app.request(`/v1/venues/${v.id}${path}`, {
    method,
    headers: { apikey: v.admin, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const put = (v: Venue, body: unknown) => send(v, "PUT", "/online-booking", body);
const read = async (v: Venue) => (await send(v, "GET", "/online-booking")).json();
const publicConfig = (bookingKey: string) => app.request(`/v1/public/${bookingKey}`);

async function ok(request: Response | Promise<Response>) {
  const res = await request;
  const body = await res.json();
  expect(res.status, JSON.stringify(body)).toBe(200);
  return body;
}

async function refused(request: Response | Promise<Response>, expected: unknown = REQUIRED, status = 409) {
  const res = await request;
  expect(res.status).toBe(status);
  expect(await res.json()).toEqual(expected);
}

const turnOn = (v: Venue, more: Record<string, unknown> = {}) => ok(put(v, { enabled: true, privacyNoticeUrl: NOTICE_URL, ...more }));

/** A venue on without a notice, as an engine older than C109 leaves it. No route can make one now. */
async function onWithoutNotice(v: Venue): Promise<string> {
  const { bookingKey } = await turnOn(v);
  await db.update(venueOnlineBooking).set({ privacyNoticeUrl: null }).where(sql`venue_id = ${v.id}`);
  return bookingKey;
}

describe("C109 online booking needs a privacy notice", () => {
  it("refuses the first enable without a URL and stores nothing of the body", async () => {
    const v = await makeVenue();
    for (const body of [{ enabled: true }, { enabled: true, privacyNoticeUrl: null }]) {
      await refused(put(v, { ...body, leadTimeMinutes: 90, controllerName: "Casa Alba, S.L." }));
    }
    expect(await read(v)).toMatchObject({ enabled: false, bookingKey: null, leadTimeMinutes: 0, controllerName: null });
  });

  it("turns on with the URL in the same body or already stored", async () => {
    const together = await makeVenue();
    const { bookingKey } = await turnOn(together);
    expect((await ok(publicConfig(bookingKey))).privacyNoticeUrl).toBe(NOTICE_URL);

    const before = await makeVenue();
    await ok(put(before, { privacyNoticeUrl: NOTICE_URL }));
    expect(await ok(put(before, { enabled: true }))).toMatchObject({ enabled: true, privacyNoticeUrl: NOTICE_URL });
  });

  it("refuses to clear the URL of a venue that is on, and keeps the rest of the settings", async () => {
    const v = await makeVenue();
    const { bookingKey } = await turnOn(v);
    await refused(put(v, { privacyNoticeUrl: null, askConsent: true }));
    expect(await read(v)).toMatchObject({ enabled: true, privacyNoticeUrl: NOTICE_URL, askConsent: false });
    expect((await ok(publicConfig(bookingKey))).privacyNoticeUrl).toBe(NOTICE_URL);

    const other = "https://casa.example.com/aviso";
    expect(await ok(put(v, { privacyNoticeUrl: other }))).toMatchObject({ privacyNoticeUrl: other });
  });

  it("lets a venue clear the URL while off or while turning off, and asks for it to turn on again", async () => {
    const v = await makeVenue();
    const { bookingKey } = await turnOn(v);
    expect(await ok(put(v, { enabled: false, privacyNoticeUrl: null }))).toMatchObject({ enabled: false, privacyNoticeUrl: null });
    await refused(put(v, { enabled: true }));
    expect((await publicConfig(bookingKey)).status).toBe(404);
    await ok(put(v, { privacyNoticeUrl: NOTICE_URL }));
    expect(await ok(put(v, { privacyNoticeUrl: null }))).toMatchObject({ privacyNoticeUrl: null });
  });

  it("reports an incomplete venue before the missing notice", async () => {
    const v = await makeVenue({ name: "" });
    await refused(put(v, { enabled: true }), {
      code: "online_booking_incomplete",
      message: "online_booking_incomplete",
      retryable: false,
    });
  });

  it("keeps a venue that is on without a URL running and lets it save its other settings", async () => {
    const v = await makeVenue();
    const bookingKey = await onWithoutNotice(v);
    expect((await ok(publicConfig(bookingKey))).privacyNoticeUrl).toBeNull();
    for (const body of [{ leadTimeMinutes: 15 }, { enabled: true }, { enabled: true, privacyNoticeUrl: null, askConsent: true }]) {
      expect(await ok(put(v, body))).toMatchObject({ enabled: true, privacyNoticeUrl: null });
    }
    expect(await read(v)).toMatchObject({ leadTimeMinutes: 15, askConsent: true });
  });

  it("holds that venue to the rule once it stores a URL or is turned off", async () => {
    const stores = await makeVenue();
    await onWithoutNotice(stores);
    await ok(put(stores, { privacyNoticeUrl: NOTICE_URL }));
    await refused(put(stores, { privacyNoticeUrl: null }));

    const off = await makeVenue();
    const bookingKey = await onWithoutNotice(off);
    await ok(put(off, { enabled: false }));
    await refused(put(off, { enabled: true }));
    expect((await publicConfig(bookingKey)).status).toBe(404);
  });

  it("does not let one venue's missing notice loosen the rule for another", async () => {
    await onWithoutNotice(await makeVenue());
    await refused(put(await makeVenue(), { enabled: true }));
  });
});

describe("C110 the controller settings", () => {
  it("reads null by default, stores a trimmed line, keeps it when absent and clears it with null or blank", async () => {
    const v = await makeVenue();
    expect(await read(v)).toMatchObject({ controllerName: null, controllerContact: null });
    const written = { controllerName: "Casa Alba Hostelería, S.L.", controllerContact: "Calle Luna 3, 28004 Madrid" };
    expect(await ok(put(v, { controllerName: `  ${written.controllerName}\n`, controllerContact: ` ${written.controllerContact} ` }))).toMatchObject(written);
    await ok(put(v, { locale: "en" }));
    expect(await read(v)).toMatchObject(written);
    expect(await ok(put(v, { controllerName: null, controllerContact: "   " }))).toMatchObject({ controllerName: null, controllerContact: null });
  });

  it("takes a value at the limit and refuses anything that is not one bounded line", async () => {
    const v = await makeVenue();
    const longest = { controllerName: "n".repeat(200), controllerContact: "c".repeat(300) };
    expect(await ok(put(v, longest))).toMatchObject(longest);
    const bad = [
      { controllerName: "n".repeat(201) },
      { controllerContact: "c".repeat(301) },
      { controllerName: "Casa\nAlba" },
      { controllerContact: "a\u0000b" },
      { controllerContact: "a b" },
      { controllerName: "a\tb" },
      { controllerName: 7 },
      { controllerContact: ["privacidad@example.com"] },
    ];
    for (const body of bad) {
      const res = await put(v, { ...body, locale: "en" });
      expect(res.status, JSON.stringify(body).slice(0, 60)).toBe(400);
      expect((await res.json()).code).toBe("invalid_request");
    }
    expect(await read(v)).toMatchObject({ ...longest, locale: "es" });
  });

  it("is for an admin only", async () => {
    const v = await makeVenue();
    await addKey(db, `${v.id}-write`, `write-${v.id}`, [v.id], "write");
    const res = await put({ ...v, admin: `${v.id}-write` }, { controllerName: "Otro" });
    expect(res.status).toBe(403);
    expect((await read(v)).controllerName).toBeNull();
  });
});

describe("C110 the public config names the controller", () => {
  const controller = async (bookingKey: string) => (await ok(publicConfig(bookingKey))).controller;

  it("falls back to the venue's name and to what it publishes, and prefers what the venue wrote", async () => {
    const v = await makeVenue();
    const { bookingKey } = await turnOn(v);
    expect(await controller(bookingKey)).toEqual({ name: v.name, contact: null });

    const profile = { street: "Calle Mayor 1", locality: "Madrid", postalCode: "28013", country: "ES" };
    await ok(send(v, "PUT", "/public-profile", profile));
    expect(await controller(bookingKey)).toEqual({ name: v.name, contact: null });

    await ok(send(v, "PUT", "/public-profile", { phone: "+34 910 000 000" }));
    expect(await controller(bookingKey)).toEqual({ name: v.name, contact: "+34 910 000 000" });

    await ok(send(v, "PUT", "/public-profile", { publicProfileEnabled: true }));
    expect(await controller(bookingKey)).toEqual({ name: v.name, contact: "Calle Mayor 1, 28013 Madrid" });

    await ok(put(v, { controllerName: "Casa Alba, S.L.", controllerContact: "privacidad@example.com" }));
    expect(await controller(bookingKey)).toEqual({ name: "Casa Alba, S.L.", contact: "privacidad@example.com" });

    await ok(put(v, { controllerContact: null }));
    expect(await controller(bookingKey)).toEqual({ name: "Casa Alba, S.L.", contact: "Calle Mayor 1, 28013 Madrid" });

    await ok(send(v, "PUT", "/public-profile", { publicProfileEnabled: false }));
    expect(await controller(bookingKey)).toEqual({ name: "Casa Alba, S.L.", contact: "+34 910 000 000" });
  });

  it("never takes the contact from the notice address, the sender or a member's email", async () => {
    const v = await makeVenue({ noticeAddress: NOTICE_ADDRESS, fromEmail: "reservas@example.invalid", publicStreet: "Calle Oculta 9" });
    await db.insert(user).values({ id: "member", name: "Marta", email: "marta@example.invalid", emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
    await db.insert(venueMemberships).values({ userId: "member", venueId: v.id, role: "admin" });
    const { bookingKey } = await turnOn(v);
    const answer = await ok(publicConfig(bookingKey));
    expect(answer.controller).toEqual({ name: v.name, contact: null });
    const text = JSON.stringify(answer);
    for (const secret of [NOTICE_ADDRESS, "reservas@example.invalid", "marta@example.invalid", "Calle Oculta"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("keeps each venue's controller to its own key", async () => {
    const a = await makeVenue();
    const b = await makeVenue();
    const keyA = (await turnOn(a, { controllerName: "Sociedad A", controllerContact: "a@example.com" })).bookingKey;
    const keyB = (await turnOn(b)).bookingKey;
    expect(await controller(keyA)).toEqual({ name: "Sociedad A", contact: "a@example.com" });
    expect(await controller(keyB)).toEqual({ name: b.name, contact: null });
  });
});

describe("the hosted demo shows the controller (ADR-0022)", () => {
  it("builds a sandbox whose widget config names the invented controller and links a notice", async () => {
    vi.stubEnv("DEMO_MODE", "1");
    try {
      await db.insert(user).values({ id: "visitor", name: "V", email: "visitor@example.com", emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
      const { bookingKey } = await provisionSandbox(db, "visitor", { origin: null });
      const answer = await ok(publicConfig(bookingKey!));
      expect(answer.controller).toEqual({
        name: DEMO_TEMPLATE.onlineBooking.controllerName,
        contact: "privacidad@example.invalid",
      });
      expect(answer.privacyNoticeUrl).toBe(DEMO_TEMPLATE.onlineBooking.privacyNoticeUrl);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
