// ADR-0017 stage 8: the self-service link by email, and the venue's notice of a guest cancel (C43, C44, C50, C51).
// The provider is stubbed at `fetch`, so each mail is read exactly as it would leave, attachments included.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.PUBLIC_CHALLENGE_SECRET = "test-secret-for-the-self-service-emails";
  process.env.PUBLIC_POW_DIFFICULTY = "0";
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { events, selfServiceLinks, sentEmails, services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { LINK_EMAIL_KIND, REPLAY_LINK_EMAILS } from "../src/lib/notifications";
import { challengeConfigFromEnv, issueChallenge, solve } from "../src/lib/public-challenge";
import { addDays, localDateTime } from "../src/lib/time";
import { runWebhookDeliveries, webhookDepsFromEnv } from "../src/lib/webhooks";

interface Mail {
  to: string[];
  subject: string;
  text: string;
  html: string;
  attachments?: { filename: string; content: string }[];
}

const config = challengeConfigFromEnv();
const ahead = (days: number) => addDays(localDateTime(new Date(), "Europe/Madrid").date, days);
const NOTICE = "sala@example.com";

let outbox: Mail[] = [];
/** When set, the provider refuses and quotes the whole request back, the worst a provider could do. */
let refuse = false;
const webhookBodies: string[] = [];
let receiver: Server;
let receiverUrl: string;

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE webhook_endpoints, events, tombstones, idempotency_keys, table_allocations, reservations, guests, guest_blocklist, grants, api_keys, services, tables, venue_online_booking, sent_emails, venues RESTART IDENTITY CASCADE`,
  );
  receiver = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      webhookBodies.push(Buffer.concat(chunks).toString("utf8"));
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
  receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
});

afterAll(async () => {
  await new Promise((resolve) => receiver.close(resolve));
});

beforeEach(() => {
  outbox = [];
  refuse = false;
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) !== "https://api.resend.com/emails") return real(input, init);
    if (refuse) return new Response(`bad request: ${String(init?.body)}`, { status: 403 });
    outbox.push(JSON.parse(String(init?.body)));
    return new Response("{}", { status: 200 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

interface Venue {
  id: string;
  admin: string;
  key: string;
}

const mailing = { notificationsEnabled: true, resendApiKey: "re_test", fromEmail: "venue@example.com", noticeAddress: NOTICE };

let venueCount = 0;
async function makeVenue(venue: Partial<typeof venues.$inferInsert> = mailing): Promise<Venue> {
  venueCount += 1;
  const id = `se-${venueCount}`;
  await db.insert(venues).values({ enabled: true, id, name: `Casa ${venueCount}`, timezone: "Europe/Madrid", ...venue });
  await db.insert(services).values({ venueId: id, name: "dinner", openStart: "20:00", openEnd: "23:00" });
  await db.insert(tables).values([0, 1, 2, 3, 4].map((i) => ({ id: `${id}-t${i}`, venueId: id, name: `T${i}`, seats: 4 })));
  const admin = `${id}-admin`;
  await addKey(db, admin, `admin-${id}`, [id], "admin");
  const res = await app.request(`/v1/venues/${id}/online-booking`, {
    method: "PUT",
    headers: { apikey: admin, "content-type": "application/json" },
    body: JSON.stringify({ enabled: true, privacyNoticeUrl: "https://casa.example.com/privacy", maxOpenBookingsPerContact: null }),
  });
  if (res.status !== 200) throw new Error(`enable failed: ${await res.text()}`);
  return { id, admin, key: (await res.json()).bookingKey };
}

let contacts = 0;
const nextContact = () => `guest.${++contacts}@example.com`;

function publicCreate(v: Venue, contact: string, extra: Record<string, unknown> = {}) {
  const challenge = issueChallenge(config, v.key, Date.now() - 10_000);
  const key = crypto.randomUUID();
  const body = JSON.stringify({
    date: ahead(30),
    time: "20:00",
    partySize: 2,
    guest: { name: "Ana Prado", contact },
    challenge,
    solution: solve(challenge),
    ...extra,
  });
  const send = () =>
    app.request(`/v1/public/${v.key}/reservations`, {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": key },
      body,
    });
  return send;
}

async function book(v: Venue, contact: string, extra: Record<string, unknown> = {}) {
  const send = publicCreate(v, contact, extra);
  const res = await send();
  if (res.status !== 200) throw new Error(`create failed: ${await res.text()}`);
  const { selfServiceToken } = await res.json();
  const [link] = await db
    .select({ reservationId: selfServiceLinks.reservationId })
    .from(selfServiceLinks)
    .where(eq(selfServiceLinks.id, selfServiceToken.split(".")[0]));
  return { id: link!.reservationId, token: selfServiceToken as string, replay: send };
}

function staff(v: Venue, path: string, payload: unknown, key = crypto.randomUUID()) {
  return app.request(`/v1/venues/${v.id}${path}`, {
    method: "POST",
    headers: { apikey: v.admin, "content-type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(payload),
  });
}

async function staffBook(v: Venue, contact: string) {
  const res = await staff(v, "/reservations", { date: ahead(31), time: "21:00", partySize: 2, guest: { name: "Lucía", contact } });
  expect(res.status).toBe(200);
  return (await res.json()).id as string;
}

const guestWrite = (path: "modify" | "cancel", token: string, payload?: unknown, key: string = crypto.randomUUID()) =>
  app.request(`/v1/public/self-service/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": key, "X-Self-Service-Token": token },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  });

const read = (token: string) => app.request("/v1/public/self-service", { headers: { "X-Self-Service-Token": token } });

// Sends run after the answer. This gives them, and any that should not happen, the time to arrive.
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

async function mails(count: number, address?: string): Promise<Mail[]> {
  const of = () => (address ? outbox.filter((m) => m.to.includes(address)) : outbox);
  await vi.waitFor(() => expect(of().length).toBeGreaterThanOrEqual(count), { timeout: 5_000 });
  await settle();
  expect(of()).toHaveLength(count);
  return of();
}

const TOKEN = /\/r\?lang=([a-z]{2})#([0-9a-f-]{36}\.[A-Za-z0-9_-]{43})/g;
const tokensIn = (text: string) => [...text.matchAll(TOKEN)].map((m) => m[2]!);
const ics = (mail: Mail) => Buffer.from(mail.attachments![0]!.content, "base64").toString("utf8").replace(/\r\n /g, "");
/** Every part of a mail, the calendar file decoded, so a secret cannot hide in any of them. */
const whole = (mail: Mail) => [mail.subject, mail.text, mail.html, ...(mail.attachments ? [ics(mail)] : [])].join("\n");
const secretOf = (token: string) => token.split(".")[1]!;

describe("the confirmation of an online booking carries the link (C43)", () => {
  it("sends one confirmation whose link is the one the create returned, and keeps it out of everything else", async () => {
    const v = await makeVenue();
    const contact = nextContact();
    const b = await book(v, contact);

    const [confirmation] = await mails(1, contact);
    expect(confirmation!.subject).toContain("Reserva confirmada");
    expect([...new Set(tokensIn(confirmation!.text))]).toEqual([b.token]);
    expect(confirmation!.text).toContain("Gestionar mi reserva: http://localhost:3000/r?lang=es#");
    expect(confirmation!.text).toContain("No reenvíes este correo");
    expect(confirmation!.html).toContain(`#${b.token}"`);
    expect((await read(b.token)).status).toBe(200);
    // The calendar file and the calendar link leave for other services, so neither carries it.
    expect(ics(confirmation!)).not.toContain(secretOf(b.token));
    const calendar = /https:\/\/calendar\.google\.com\S+/.exec(confirmation!.text)![0];
    expect(decodeURIComponent(calendar)).not.toContain(secretOf(b.token));

    const [notice] = await mails(1, NOTICE);
    expect(notice!.subject).toContain("Nueva reserva");
    expect(whole(notice!)).not.toContain(secretOf(b.token));
  });

  it("puts the guest's language in the link, also one with no email catalog", async () => {
    const v = await makeVenue();
    const contact = nextContact();
    await book(v, contact, { locale: "fr" });
    const [confirmation] = await mails(1, contact);
    expect(confirmation!.text).toContain("/r?lang=fr#");
  });

  it("builds the link on the widget address when the instance has one, never on the request's host", async () => {
    vi.resetModules();
    vi.stubEnv("WIDGET_ADDRESS", "https://reservas.example.com");
    const { default: withWidget } = await import("../src/app");
    const v = await makeVenue();
    const contact = nextContact();
    const challenge = issueChallenge(config, v.key, Date.now() - 10_000);
    const res = await withWidget.request(`/v1/public/${v.key}/reservations`, {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID(), Host: "evil.example" },
      body: JSON.stringify({ date: ahead(30), time: "20:00", partySize: 2, guest: { name: "Ana", contact }, challenge, solution: solve(challenge) }),
    });
    expect(res.status).toBe(200);
    const { selfServiceToken } = await res.json();
    const [confirmation] = await mails(1, contact);
    expect(confirmation!.text).toContain(`https://reservas.example.com/r?lang=es#${selfServiceToken}`);
  });

  it("sends nothing with email off, and nothing to a guest who left a phone", async () => {
    const off = await makeVenue({ ...mailing, notificationsEnabled: false });
    await book(off, nextContact());
    await settle();
    expect(outbox).toEqual([]);

    const v = await makeVenue();
    await book(v, "+34 600 000 000");
    const [only] = await mails(1);
    expect(only!.to).toEqual([NOTICE]);
  });

  it("sends a booking staff made no link: it has none until staff issue one", async () => {
    const v = await makeVenue();
    const contact = nextContact();
    await staffBook(v, contact);
    const [confirmation] = await mails(1, contact);
    expect(tokensIn(confirmation!.text)).toEqual([]);
    expect(confirmation!.text).not.toContain("enlace");
  });
});

describe("a repeated public create emails the new link (C44)", () => {
  it("sends one self_service_link email with the rotated token and no second confirmation", async () => {
    const v = await makeVenue();
    const contact = nextContact();
    const b = await book(v, contact);
    await mails(1, contact);

    const { selfServiceToken } = await (await b.replay()).json();
    const sent = await mails(2, contact);
    const link = sent[1]!;
    expect(link.subject).toContain("Tu enlace para gestionar tu reserva");
    expect([...new Set(tokensIn(link.text))]).toEqual([selfServiceToken]);
    expect(link.text).toContain("Los enlaces anteriores de esta reserva ya no funcionan.");
    expect(link.attachments).toBeUndefined();
    expect((await read(b.token)).status).toBe(404);
    expect((await read(selfServiceToken)).status).toBe(200);
    expect(await db.select().from(sentEmails).where(and(eq(sentEmails.reservationId, b.id), eq(sentEmails.kind, LINK_EMAIL_KIND)))).toHaveLength(1);
  });

  it("stops emailing after the cap, while every repeat still rotates", async () => {
    const v = await makeVenue();
    const contact = nextContact();
    const b = await book(v, contact);
    await mails(1, contact);
    let last = b.token;
    for (let i = 1; i <= REPLAY_LINK_EMAILS.perReservation; i++) {
      last = (await (await b.replay()).json()).selfServiceToken;
      await mails(1 + i, contact);
    }
    const past = (await (await b.replay()).json()).selfServiceToken;
    expect(past).not.toBe(last);
    await mails(1 + REPLAY_LINK_EMAILS.perReservation, contact);
    expect((await read(past)).status).toBe(200);
    expect((await read(last)).status).toBe(404);

    // A staff reissue is never held back by the repeats.
    expect((await staff(v, `/reservations/${b.id}/self-service-link`, {})).status).toBe(200);
    await mails(2 + REPLAY_LINK_EMAILS.perReservation, contact);
  });

  it("gives two concurrent requests with one key one confirmation and one link email", async () => {
    const v = await makeVenue();
    const contact = nextContact();
    const send = publicCreate(v, contact);
    const answers = await Promise.all([send(), send()]);
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    const tokens = await Promise.all(answers.map(async (a) => (await a.json()).selfServiceToken as string));
    const sent = await mails(2, contact);
    expect(sent.map((m) => m.subject.split(" ")[0]).sort()).toEqual(["Reserva", "Tu"]);
    const linkMail = sent.find((m) => m.subject.startsWith("Tu"))!;
    const live = tokensIn(linkMail.text)[0]!;
    expect(tokens).toContain(live);
    expect((await read(live)).status).toBe(200);
  });

  it("sends nothing for a repeat of a booking that is no longer booked", async () => {
    const v = await makeVenue();
    const contact = nextContact();
    const b = await book(v, contact);
    await mails(1, contact);
    expect((await staff(v, `/reservations/${b.id}/cancel`, {})).status).toBe(200);
    await mails(2, contact);
    expect((await (await b.replay()).json()).selfServiceToken).toBeNull();
    await mails(2, contact);
  });
});

describe("a staff reissue emails the new link (C51)", () => {
  it("mails the token it returns, again on a repeat of the key, and to a booking staff made", async () => {
    const v = await makeVenue();
    const contact = nextContact();
    const id = await staffBook(v, contact);
    await mails(1, contact);
    const key = crypto.randomUUID();
    const first = await (await staff(v, `/reservations/${id}/self-service-link`, {}, key)).json();
    let sent = await mails(2, contact);
    expect([...new Set(tokensIn(sent[1]!.text))]).toEqual([first.selfServiceToken]);
    expect((await read(first.selfServiceToken)).status).toBe(200);

    const second = await (await staff(v, `/reservations/${id}/self-service-link`, {}, key)).json();
    sent = await mails(3, contact);
    expect([...new Set(tokensIn(sent[2]!.text))]).toEqual([second.selfServiceToken]);
    expect((await read(first.selfServiceToken)).status).toBe(404);
  });

  it("returns the link and sends nothing with email off or a phone contact", async () => {
    const off = await makeVenue({ ...mailing, notificationsEnabled: false });
    const a = await staffBook(off, nextContact());
    expect((await staff(off, `/reservations/${a}/self-service-link`, {})).status).toBe(200);
    const v = await makeVenue();
    const b = await staffBook(v, "+34 600 000 001");
    await mails(1, NOTICE);
    expect((await staff(v, `/reservations/${b}/self-service-link`, {})).status).toBe(200);
    await settle();
    expect(outbox.map((m) => m.to)).toEqual([[NOTICE]]);
  });
});

describe("changes and cancellations (C50)", () => {
  it("mails a change without the link and points at the one the guest holds", async () => {
    const v = await makeVenue();
    const contact = nextContact();
    const b = await book(v, contact);
    await mails(1, contact);
    expect((await guestWrite("modify", b.token, { partySize: 3, version: 1 })).status).toBe(200);
    const sent = await mails(2, contact);
    expect(sent[1]!.subject).toContain("Reserva modificada");
    expect(sent[1]!.text).toContain("usa el enlace que recibiste al reservar");
    expect(whole(sent[1]!)).not.toContain(secretOf(b.token));
    expect(tokensIn(sent[1]!.text)).toEqual([]);

    const other = nextContact();
    const id = await staffBook(v, other);
    await mails(1, other);
    expect((await staff(v, `/reservations/${id}/modify`, { version: 1, partySize: 4 })).status).toBe(200);
    const changed = await mails(2, other);
    expect(changed[1]!.text).not.toContain("enlace");
  });

  it("tells the venue when the guest cancels, once, and the guest's cancellation has no link", async () => {
    const v = await makeVenue();
    const contact = nextContact();
    const b = await book(v, contact, { locale: "fr" });
    await mails(1, contact);
    await mails(1, NOTICE);
    const key = crypto.randomUUID();
    expect((await guestWrite("cancel", b.token, undefined, key)).status).toBe(200);
    const guest = await mails(2, contact);
    const venue = await mails(2, NOTICE);
    expect(guest[1]!.subject).toContain("Reserva cancelada");
    expect(venue[1]!.subject).toContain("Reserva cancelada: 2 personas");
    expect(venue[1]!.text).toContain("Reserva cancelada por el cliente");
    expect(venue[1]!.text).toContain("A nombre de: Ana Prado");
    expect(venue[1]!.text).not.toContain(contact);
    for (const mail of [guest[1]!, venue[1]!]) {
      expect(whole(mail)).not.toContain(secretOf(b.token));
      expect(tokensIn(mail.text)).toEqual([]);
    }

    expect((await guestWrite("cancel", b.token, undefined, key)).status).toBe(200);
    await mails(2, contact);
    await mails(2, NOTICE);
  });

  it("sends the venue no notice for a cancel its own staff made, or with no notice address", async () => {
    const v = await makeVenue();
    const b = await book(v, nextContact());
    await mails(1, NOTICE);
    expect((await staff(v, `/reservations/${b.id}/cancel`, {})).status).toBe(200);
    await mails(1, NOTICE);

    outbox = [];
    const quiet = await makeVenue({ ...mailing, noticeAddress: "" });
    const contact = nextContact();
    const c = await book(quiet, contact);
    await mails(1);
    expect((await guestWrite("cancel", c.token)).status).toBe(200);
    expect((await mails(2)).every((m) => m.to.includes(contact))).toBe(true);
  });
});

describe("the link stays out of logs, events, webhooks and other answers", () => {
  it("is not logged when the provider refuses a mail and quotes it back", async () => {
    const v = await makeVenue();
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args.map(String).join(" ")));
    }
    refuse = true;
    const b = await book(v, nextContact());
    const { selfServiceToken } = await (await b.replay()).json();
    const reissued = await (await staff(v, `/reservations/${b.id}/self-service-link`, {})).json();
    await vi.waitFor(() => expect(lines.filter((l) => l.includes("403")).length).toBeGreaterThanOrEqual(3));
    await settle();
    for (const token of [b.token, selfServiceToken, reissued.selfServiceToken]) {
      expect(lines.join("\n")).not.toContain(secretOf(token));
    }
    // A mail with no link keeps the provider's reason, which is how an operator finds a bad sender.
    expect(lines.some((l) => l.includes("bad request"))).toBe(true);
  });

  it("is in no event, webhook payload, sent_emails row or staff answer, and public payloads hold no guest data", async () => {
    vi.stubEnv("WEBHOOK_ALLOW_INSECURE", "true");
    const v = await makeVenue();
    const admin = { apikey: v.admin, "content-type": "application/json" };
    const hook = await app.request(`/v1/venues/${v.id}/webhooks`, { method: "POST", headers: admin, body: JSON.stringify({ url: receiverUrl }) });
    expect(hook.status).toBe(201);
    webhookBodies.length = 0;

    const contact = nextContact();
    const b = await book(v, contact, { commentary: "Terraza si se puede" });
    const { selfServiceToken } = await (await b.replay()).json();
    expect((await guestWrite("modify", selfServiceToken, { partySize: 3, version: 1 })).status).toBe(200);
    expect((await guestWrite("cancel", selfServiceToken)).status).toBe(200);
    await staffBook(v, nextContact());
    await runWebhookDeliveries(db, { ...webhookDepsFromEnv(), now: () => new Date(Date.now() + 5_000) });

    const delivered = webhookBodies.map((body) => JSON.parse(body));
    expect(delivered.map((d) => d.type)).toEqual(["created", "modified", "cancelled", "created"]);
    const [publicCreated, , , staffCreated] = delivered;
    expect(Object.keys(publicCreated).sort()).toEqual(Object.keys(staffCreated).sort());

    const answers = await Promise.all(
      [`/reservations/${b.id}`, "/reservations", "/events", `/agenda?date=${ahead(30)}`].map(async (path) => {
        const res = await app.request(`/v1/venues/${v.id}${path}`, { headers: admin });
        expect(res.status, path).toBe(200);
        return res.text();
      }),
    );
    const elsewhere = JSON.stringify([
      webhookBodies,
      answers,
      await db.select().from(events).where(eq(events.venueId, v.id)),
      await db.select().from(sentEmails).where(eq(sentEmails.venueId, v.id)),
    ]);
    for (const token of [b.token, selfServiceToken]) expect(elsewhere).not.toContain(secretOf(token));
    const payloads = webhookBodies.join("\n");
    for (const data of [contact, "Ana Prado", "Terraza"]) expect(payloads).not.toContain(data);
  });
});
