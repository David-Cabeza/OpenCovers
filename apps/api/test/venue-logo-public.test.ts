// ADR-0042 step 3: the public address of an uploaded logo (C120), the effective logo in the public answers and the
// guest emails (C121), and what both read after a removal or an operator's takedown (C122).
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const saved = vi.hoisted(() => {
  const before = { WIDGET_ADDRESS: process.env.WIDGET_ADDRESS, BETTER_AUTH_URL: process.env.BETTER_AUTH_URL };
  process.env.WIDGET_ADDRESS = "book.example.com";
  process.env.BETTER_AUTH_URL = "https://app.example.com";
  return before;
});

const mail = vi.hoisted(() => ({ html: [] as string[] }));
vi.mock("../src/lib/mailer", async (original) => ({
  ...(await original<typeof import("../src/lib/mailer")>()),
  sendEmail: async (_key: string, _from: string, _to: string, _subject: string, _text: string, html: string) => {
    mail.html.push(html);
  },
}));

afterAll(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { removeLogo, setLogo, takeDownLogo, type VenueLogo } from "../src/lib/logo";
import { readLogo } from "../src/lib/logo-image";
import { notifyReservation } from "../src/lib/notifications";
import { createReservation } from "../src/lib/reservations";
import { jpegSized, png } from "./logo-files";

const ORIGIN = "https://book.example.com";
const THEME_LOGO = "https://cdn.example.com/theme-logo.png";
const VENUE = "logo-pub";
const OTHER = "logo-pub-other";
let counter = 0;
const keys: Record<string, string> = {};

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, events, tombstones, idempotency_keys, table_allocations, reservations, guests, grants, api_keys, services, tables, venue_online_booking, venues RESTART IDENTITY CASCADE`,
  );
  mail.html.length = 0;
  for (const id of [VENUE, OTHER]) {
    await db.insert(venues).values({
      id,
      name: `Casa ${id}`,
      timezone: "Europe/Madrid",
      enabled: true,
      notificationsEnabled: true,
      resendApiKey: "re_test",
      fromEmail: "venue@example.invalid",
    });
    await db.insert(services).values({ venueId: id, name: "all", openStart: "00:00", openEnd: "24:00" });
    await db.insert(tables).values({ id: "1", venueId: id, name: "1", seats: 4 });
    await addKey(db, `${id}-admin`, "admin", [id], "admin");
    const theme = id === VENUE ? { logoUrl: THEME_LOGO } : {};
    const res = await app.request(`/v1/venues/${id}/online-booking`, {
      method: "PUT",
      headers: { apikey: `${id}-admin`, "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, privacyNoticeUrl: "https://casa.example.com/privacy", theme }),
    });
    if (res.status !== 200) throw new Error(`enable failed: ${await res.text()}`);
    keys[id] = (await res.json()).bookingKey;
  }
});

async function upload(venueId: string, file: Buffer, type: "image/png" | "image/jpeg" = "image/png"): Promise<VenueLogo> {
  const read = readLogo(file, type);
  if (!read.ok) throw new Error(read.code);
  const result = await setLogo(db, venueId, `k-${++counter}`, read.image, ORIGIN);
  if (!result.ok) throw new Error(result.code);
  return result.logo;
}

const pathOf = (logo: VenueLogo) => new URL(logo.url!).pathname;
const widget = (path: string, init?: RequestInit) => app.request(`http://book.example.com${path}`, init);
const VALID_ID = "A".repeat(22);
const VALID_HASH = "0".repeat(64);

/** Status, headers and body of the plain 404 every refused address answers. */
async function shape(res: Response) {
  return { status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() };
}

describe("the public address (C120)", () => {
  it("serves the stored PNG byte for byte with the fixed headers, and no cookie or venue data", async () => {
    const file = png(64, 64);
    const logo = await upload(VENUE, file);
    expect(logo.url).toMatch(new RegExp(`^${ORIGIN}/w/logo/[A-Za-z0-9_-]{22}/${logo.sha256}\\.png$`));
    const res = await widget(pathOf(logo));
    expect(res.status).toBe(200);
    expect(Object.fromEntries(res.headers)).toEqual({
      "content-type": "image/png",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cross-origin-resource-policy": "cross-origin",
      "referrer-policy": "no-referrer",
      "cache-control": "public, max-age=31536000, immutable",
    });
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.equals(file)).toBe(true);
    expect(body.includes(VENUE)).toBe(false);
    expect(pathOf(logo)).not.toContain(VENUE);
  });

  it("answers HEAD with the same headers and no body", async () => {
    const logo = await upload(VENUE, png(64, 64));
    const get = await widget(pathOf(logo));
    const head = await widget(pathOf(logo), { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(Object.fromEntries(head.headers)).toEqual(Object.fromEntries(get.headers));
    expect(await head.text()).toBe("");
  });

  it("serves a JPEG as image/jpeg, and the current hash with the other extension is the same 404 as an unknown id", async () => {
    const logo = await upload(VENUE, jpegSized(64, 64), "image/jpeg");
    expect(pathOf(logo)).toMatch(/\.jpg$/);
    const res = await widget(pathOf(logo));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");

    const unknown = await shape(await widget(`/w/logo/${VALID_ID}/${VALID_HASH}.png`));
    expect(unknown.status).toBe(404);
    expect(await shape(await widget(pathOf(logo).replace(/\.jpg$/, ".png")))).toEqual(unknown);
  });

  it("redirects an old hash to the current path with a short cache, even when a PNG replaced a JPEG", async () => {
    const first = await upload(VENUE, jpegSized(64, 64), "image/jpeg");
    const second = await upload(VENUE, png(64, 64, { seed: 1 }));
    const third = await upload(VENUE, png(64, 64, { seed: 2 }));
    for (const old of [first, second]) {
      const res = await widget(pathOf(old));
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe(pathOf(third));
      expect(res.headers.get("cache-control")).toBe("public, max-age=300");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await res.text()).toBe("");
    }
    // An old address with the other extension follows too: the hash, not the extension, says it is old.
    const swapped = await widget(pathOf(second).replace(/\.png$/, ".jpg"));
    expect(swapped.headers.get("location")).toBe(pathOf(third));
    expect((await widget(pathOf(third))).status).toBe(200);
  });

  it("answers one 404 for a removal, a takedown, an unknown id and every malformed address", async () => {
    const baseline = await shape(await widget(`/w/logo/${VALID_ID}/${VALID_HASH}.png`));
    expect(baseline.status).toBe(404);
    expect(baseline.body).not.toContain(VENUE);

    const logo = await upload(VENUE, png(64, 64));
    const id = pathOf(logo).split("/")[3]!;
    const hostile = [
      `/w/logo/${id}/${logo.sha256.toUpperCase()}.png`,
      `/w/logo/${id}/${logo.sha256}.PNG`,
      `/w/logo/${id}/${logo.sha256}.jpeg`,
      `/w/logo/${id}/${logo.sha256}.svg`,
      `/w/logo/${id}/${logo.sha256}`,
      `/w/logo/${id}/${logo.sha256.slice(1)}.png`,
      `/w/logo/${id}/${logo.sha256}0.png`,
      `/w/logo/${id}/${logo.sha256}.png.svg`,
      `/w/logo/${id}x/${logo.sha256}.png`,
      `/w/logo/${id.slice(1)}/${logo.sha256}.png`,
      `/w/logo/${id.slice(0, 21)}./${logo.sha256}.png`,
      `/w/logo/..%2F..%2Fv1/${logo.sha256}.png`,
      `/w/logo/${id}/..%2F${logo.sha256}.png`,
      `/w/logo/${VENUE}/${logo.sha256}.png`,
    ];
    for (const path of hostile) expect(await shape(await widget(path)), path).toEqual(baseline);
    // Other shapes never reach the route (`%2e%2e` is resolved as `..` before routing): still a 404 and no image.
    for (const path of [`/w/logo/%2e%2e/${logo.sha256}.png`, `/w/logo/${id}/${logo.sha256}.png/x`, `/w/logo/${id}`, "/w/logo/"]) {
      const res = await widget(path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get("content-type"), path).not.toMatch(/^image\//);
    }

    await removeLogo(db, VENUE, `k-${++counter}`);
    expect(await shape(await widget(pathOf(logo)))).toEqual(baseline);

    const again = await upload(VENUE, png(64, 64, { seed: 3 }));
    expect(await takeDownLogo(db, id)).toBe(true);
    expect(await shape(await widget(pathOf(again)))).toEqual(baseline);
    // An old hash after a takedown is gone too: there is no current logo to follow.
    expect(await shape(await widget(pathOf(logo)))).toEqual(baseline);
  });

  it("never serves one venue's image under another venue's id", async () => {
    const mine = await upload(VENUE, png(64, 64, { seed: 4 }));
    const theirs = await upload(OTHER, png(64, 64, { seed: 5 }));
    const otherId = pathOf(theirs).split("/")[3]!;
    // My hash under their id is an old hash for them: it follows to their own logo, never to my bytes.
    const res = await widget(`/w/logo/${otherId}/${mine.sha256}.png`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(pathOf(theirs));
    await removeLogo(db, OTHER, `k-${++counter}`);
    expect((await widget(`/w/logo/${otherId}/${mine.sha256}.png`)).status).toBe(404);
  });

  it("is not served on the staff host, and answers nothing but GET and HEAD", async () => {
    const logo = await upload(VENUE, png(64, 64));
    const staff = await app.request(`https://app.example.com${pathOf(logo)}`);
    expect(staff.status).toBe(404);
    expect(staff.headers.get("content-type")).not.toMatch(/^image\//);
    for (const method of ["POST", "PUT", "DELETE"]) {
      expect((await widget(pathOf(logo), { method })).status, method).toBe(404);
    }
  });
});

describe("the effective logo (C121, C122)", () => {
  const publicTheme = async (venueId: string) => {
    const res = await widget(`/v1/public/${keys[venueId]}`);
    expect(res.status).toBe(200);
    return (await res.json()).venue.theme;
  };
  const storedTheme = async () => {
    const res = await app.request(`/v1/venues/${VENUE}/online-booking`, { headers: { apikey: `${VENUE}-admin` } });
    return (await res.json()).theme;
  };

  it("fills theme.logoUrl of the public config with the upload, and with the theme's again after a removal", async () => {
    expect(await publicTheme(VENUE)).toEqual({ logoUrl: THEME_LOGO });
    expect(await publicTheme(OTHER)).toEqual({});

    const logo = await upload(VENUE, png(64, 64));
    expect(await publicTheme(VENUE)).toEqual({ logoUrl: logo.url });
    expect(await storedTheme()).toEqual({ logoUrl: THEME_LOGO });

    await removeLogo(db, VENUE, `k-${++counter}`);
    expect(await publicTheme(VENUE)).toEqual({ logoUrl: THEME_LOGO });

    const other = await upload(OTHER, png(64, 64, { seed: 6 }));
    expect(await publicTheme(OTHER)).toEqual({ logoUrl: other.url });
    expect(await takeDownLogo(db, pathOf(other).split("/")[3]!)).toBe(true);
    expect(await publicTheme(OTHER)).toEqual({});
  });

  it("puts the effective logo in a guest email, read when the email is built", async () => {
    let hour = 12;
    const send = async () => {
      const res = await createReservation(
        db,
        VENUE,
        { date: "2026-11-12", time: `${hour++}:00`, durationMinutes: 60, partySize: 2, tableIds: ["1"], guestContact: "guest@example.com" },
        `r-${++counter}`,
      );
      if (!res.ok) throw new Error("create failed");
      await notifyReservation(db, VENUE, res.id, res.version, "confirmation");
      return mail.html.at(-1)!;
    };
    expect(await send()).toContain(`src="${THEME_LOGO}"`);
    const logo = await upload(VENUE, png(64, 64));
    const withUpload = await send();
    expect(withUpload).toContain(`src="${logo.url}"`);
    expect(withUpload).not.toContain(THEME_LOGO);
    await removeLogo(db, VENUE, `k-${++counter}`);
    expect(await send()).toContain(`src="${THEME_LOGO}"`);
  });
});
