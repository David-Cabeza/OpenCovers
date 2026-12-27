// ADR-0065 (C4), what only the database and the mail provider show: the address of the next mail, the sealed old values, the
// old self-service link, and the guest records that are not this booking's to change.
import { createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const mail = vi.hoisted(() => {
  process.env.PUBLIC_CHALLENGE_SECRET = "test-secret-for-guest-corrections";
  process.env.PUBLIC_POW_DIFFICULTY = "0";
  return [] as { to: string; subject: string; text: string }[];
});

vi.mock("../src/lib/mailer", async (original) => ({
  ...(await original<typeof import("../src/lib/mailer")>()),
  sendEmail: async (_key: string, _from: string, to: string, subject: string, text: string) => {
    mail.push({ to, subject, text });
  },
}));

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { blockedData, demoSandboxes, guestAudit, guests, sentEmails, services, tables, user, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { DEV_PRIVATE_KEY, openSealed } from "../src/lib/blocking";
import { challengeConfigFromEnv, issueChallenge, solve } from "../src/lib/public-challenge";
import { saturdayAhead } from "./dates";

const devPrivate = createPrivateKey({ key: Buffer.from(DEV_PRIVATE_KEY, "base64"), format: "der", type: "pkcs8" });
const SATURDAY = saturdayAhead();
const challenge = challengeConfigFromEnv();

let count = 0;
const MAILING = { notificationsEnabled: true, resendApiKey: "re_test", fromEmail: "venue@example.invalid" };

/** `email: {}` is a venue as it comes: email never switched on. */
async function makeVenue(email: Partial<typeof venues.$inferInsert> = MAILING) {
  const id = `corr-${++count}`;
  await db.insert(venues).values({
    enabled: true,
    id,
    name: `Casa ${count}`,
    timezone: "Europe/Madrid",
    noticeAddress: "notice@example.com",
    ...email,
  });
  await db.insert(services).values({ venueId: id, name: "dinner", openStart: "20:00", openEnd: "23:00" });
  await db.insert(tables).values([0, 1, 2, 3].map((i) => ({ id: `${id}-t${i}`, venueId: id, name: `T${i}`, seats: 4 })));
  const admin = `${id}-admin`;
  await addKey(db, admin, `admin-${id}`, [id], "admin");
  const res = await app.request(`/v1/venues/${id}/online-booking`, {
    method: "PUT",
    headers: { apikey: admin, "content-type": "application/json" },
    body: JSON.stringify({ enabled: true, privacyNoticeUrl: "https://casa.example.com/privacy" }),
  });
  if (res.status !== 200) throw new Error(`enable failed: ${await res.text()}`);
  return { id, admin, bookingKey: (await res.json()).bookingKey as string };
}
type Venue = Awaited<ReturnType<typeof makeVenue>>;

function staff(v: Venue, path: string, body?: unknown, method = "POST", key: string = crypto.randomUUID()) {
  return app.request(`/v1/venues/${v.id}${path}`, {
    method,
    headers: { apikey: v.admin, "content-type": "application/json", "Idempotency-Key": key },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function book(v: Venue, name: string, contact: string, time = "20:00") {
  const res = await staff(v, "/reservations", { date: SATURDAY, time, partySize: 2, guest: { name, contact } });
  expect(res.status).toBe(200);
  return (await res.json()) as { id: string; version: number; guest: { guestId: string } };
}

const correct = (v: Venue, r: { id: string; version: number }, guest: Record<string, string>, key?: string) =>
  staff(v, `/reservations/${r.id}/modify`, { version: r.version, guest }, "POST", key);

const record = async (id: string) => (await db.select().from(guests).where(eq(guests.id, id)))[0];

async function bookOnline(v: Venue, contact: string) {
  const solved = issueChallenge(challenge, v.bookingKey, Date.now() - 10_000);
  const res = await app.request(`/v1/public/${v.bookingKey}/reservations`, {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({
      date: SATURDAY,
      time: "20:00",
      partySize: 2,
      guest: { name: "Ana García", contact },
      challenge: solved,
      solution: solve(solved),
    }),
  });
  expect(res.status).toBe(200);
  const token = (await res.json()).selfServiceToken as string;
  const listed = await (await staff(v, `/agenda?date=${SATURDAY}`, undefined, "GET")).json();
  return { open: () => opens(token), booking: listed.reservations[0] as { id: string; version: number } };
}

const opens = async (token: string) =>
  (await app.request("/v1/public/self-service", { headers: { "X-Self-Service-Token": token } })).status;

/** The mails of a booking that are recorded as gone: the row follows the send. */
const recorded = async (id: string) =>
  (await db.select({ kind: sentEmails.kind }).from(sentEmails).where(eq(sentEmails.reservationId, id))).map((r) => r.kind);

/** Leaves a venue's bookings as a release without `contact_key` wrote them, and then as migration 0072 fills them. */
async function upgradeFromBefore0072(v: Venue) {
  await db.execute(sql`update reservations set contact_key = null where venue_id = ${v.id}`);
  const statements = readFileSync(new URL("../migrations/0072_contact_key.sql", import.meta.url), "utf8").split("--> statement-breakpoint");
  const fills = statements.filter((s) => /UPDATE "reservations"/.test(s) && !/CREATE (FUNCTION|TRIGGER)/.test(s));
  expect(fills).toHaveLength(2);
  for (const fill of fills) await db.execute(sql.raw(fill));
  const { rows } = await db.execute(sql`select id from reservations where venue_id = ${v.id} and contact_key is not null`);
  expect(rows).toEqual([]);
}

const logged: unknown[][] = [];
const spies: { mockRestore(): void }[] = [];

beforeAll(async () => {
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    spies.push(vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args)));
  }
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE "user", demo_sandbox, blocked_data, sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, guest_audit, guests, grants, api_keys, services, tables, venue_online_booking, venues RESTART IDENTITY CASCADE`,
  );
});

afterAll(() => {
  for (const spy of spies) spy.mockRestore();
});

describe("after a correction (C4, ADR-0065)", () => {
  it("sends the next notice to the corrected address and never again to the old one", async () => {
    const v = await makeVenue();
    const booking = await book(v, "Ana García", "ana.wrong@example.com");
    await vi.waitFor(() => expect(mail.map((m) => m.to)).toContain("ana.wrong@example.com"));
    await vi.waitFor(() => expect(mail).toHaveLength(2));
    mail.length = 0;

    expect((await correct(v, booking, { contact: "ana@example.com" })).status).toBe(200);
    await vi.waitFor(() => expect(mail.map((m) => m.to)).toEqual(["ana@example.com"]));
    mail.length = 0;
    expect((await staff(v, `/reservations/${booking.id}/cancel`)).status).toBe(200);

    await vi.waitFor(() => expect(mail.map((m) => m.to)).toEqual(["ana@example.com"]));
  });

  it("seals the old values of the booking and of its record, and logs neither", async () => {
    const v = await makeVenue();
    const booking = await book(v, "Zzoldname", "+34600123987");

    expect((await correct(v, booking, { name: "Ana García", contact: "+34600123000" })).status).toBe(200);

    const rows = await db.select().from(blockedData).where(eq(blockedData.venueId, v.id));
    const opened = rows.map((r) => [
      r.subjectKind,
      r.reason,
      openSealed(devPrivate, { venueId: v.id, subjectKind: r.subjectKind, subjectId: r.subjectId, reason: r.reason }, r.sealed),
    ]);
    expect(opened.sort()).toEqual([
      ["guest", "rectification", { email: null, phone: "+34600123987", name: "Zzoldname" }],
      ["reservation", "rectification", { guestName: "Zzoldname", guestContact: "+34600123987" }],
    ]);
    const { rows: clear } = await db.execute(sql`
      select 1 from reservations r where r::text like '%600123987%' or r::text like '%Zzoldname%'
      union all select 1 from guests g where g::text like '%600123987%' or g::text like '%Zzoldname%'
      union all select 1 from events e where e::text like '%600123%' or e::text like '%Zzoldname%'
      union all select 1 from idempotency_keys k where k::text like '%600123%'
      union all select 1 from guest_audit a where a::text like '%600123%' or a::text like '%Zzoldname%'`);
    expect(clear).toEqual([]);
    expect(JSON.stringify(logged)).not.toContain("600123");
    const audit = await db
      .select()
      .from(guestAudit)
      .where(and(eq(guestAudit.guestId, booking.guest.guestId), eq(guestAudit.action, "corrected")));
    expect(audit).toMatchObject([{ principal: `admin-${v.id}` }]);
  });

  it("ends the self-service link when the address it was mailed to is corrected", async () => {
    const v = await makeVenue();
    const { open, booking } = await bookOnline(v, "stranger@example.com");
    expect(await open()).toBe(200);

    expect((await correct(v, booking, { contact: "ana@example.com" })).status).toBe(200);

    expect(await open()).toBe(404);
  });

  it("ends no link that no mail carried, whether email is on now or not", async () => {
    const never = await makeVenue({});
    const unmailed = await bookOnline(never, "stranger@example.com");
    mail.length = 0;
    expect((await correct(never, unmailed.booking, { contact: "ana@example.com" })).status).toBe(200);
    expect(await unmailed.open()).toBe(200);
    expect(mail).toEqual([]);

    const since = await makeVenue();
    const mailed = await bookOnline(since, "stranger@example.com");
    await vi.waitFor(async () => expect(await recorded(mailed.booking.id)).toContain("confirmation"));
    await db.update(venues).set({ notificationsEnabled: false }).where(eq(venues.id, since.id));
    expect((await correct(since, mailed.booking, { contact: "ana@example.com" })).status).toBe(200);
    expect(await mailed.open()).toBe(404);
  });

  it("mails the new link to a corrected address, once, as a reissue does, and nothing for a name or a phone", async () => {
    const v = await makeVenue();
    const { open, booking } = await bookOnline(v, "ana.wrong@example.com");
    const phoned = await book(v, "Marta Ruiz", "+34600777111", "22:00");
    await vi.waitFor(async () => expect(await recorded(booking.id)).toContain("confirmation"));
    await vi.waitFor(() => expect(mail.map((m) => m.to)).toContain("notice@example.com"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    mail.length = 0;

    const renamed = await (await correct(v, booking, { name: "Ana G." })).json();
    expect((await correct(v, phoned, { contact: "+34600777222" })).status).toBe(200);
    const key = crypto.randomUUID();
    expect((await correct(v, renamed, { contact: "ana@example.com" }, key)).status).toBe(200);
    expect((await correct(v, renamed, { contact: "ana@example.com" }, key)).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(mail.map((m) => m.to)).toEqual(["ana@example.com"]);
    const token = /[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}/.exec(mail[0].text)![0];
    expect(await opens(token)).toBe(200);
    expect(await open()).toBe(404);
    expect((await staff(v, `/reservations/${booking.id}/self-service-link`)).status).toBe(200);
    await vi.waitFor(() => expect(mail).toHaveLength(2));
    expect(mail[1].subject).toBe(mail[0].subject);
  });

  it("keeps the link when the name changes, the address reads differently, or the old contact was a phone", async () => {
    const byMail = await makeVenue();
    const mailed = await bookOnline(byMail, "ana@example.com");
    expect((await correct(byMail, mailed.booking, { name: "Ana G.", contact: "Ana@Example.com" })).status).toBe(200);
    expect(await mailed.open()).toBe(200);

    const byPhone = await makeVenue();
    const phoned = await bookOnline(byPhone, "+34600222333");
    expect((await correct(byPhone, phoned.booking, { contact: "+34600222444" })).status).toBe(200);
    expect(await phoned.open()).toBe(200);
  });

  it("deletes the record its last booking leaves, and an erasure that names it counts nothing", async () => {
    const v = await makeVenue();
    const ana = await book(v, "Ana García", "+34600333111");
    const bruno = await book(v, "Bruno Gil", "+34600333111", "22:00");
    expect((await correct(v, ana, { contact: "+34600333222" })).status).toBe(200);
    expect(await record(ana.guest.guestId)).toMatchObject({ name: "Bruno Gil", phone: "+34600333111" });

    expect((await correct(v, bruno, { name: "Bruno Gil Sanz", contact: "+34600333444" })).status).toBe(200);

    expect(await record(ana.guest.guestId)).toBeUndefined();
    const erased = await (await staff(v, "/erasure", { guestId: ana.guest.guestId })).json();
    expect(erased).toMatchObject({ erasedReservations: 0, erasedGuests: 0 });
  });

  it("keeps a record that another was merged into, without the name of the one who left", async () => {
    const v = await makeVenue();
    const booking = await book(v, "Ana García", "+34600444111");
    const other = await book(v, "Ana G", "ana.g@example.com", "22:00");
    expect((await staff(v, `/reservations/${other.id}/cancel`)).status).toBe(200);
    const merged = await staff(v, `/guests/${other.guest.guestId}/merge`, { intoGuestId: booking.guest.guestId });
    expect(merged.status).toBe(200);
    // The merge moved the cancelled booking here too. Without it, only the merged record says it is shared.
    await db.execute(sql`update reservations set guest_id = null where id = ${other.id}`);
    const [before, absorbed] = [await record(booking.guest.guestId), await record(other.guest.guestId)];

    expect((await correct(v, booking, { name: "Luis", contact: "+34600444222" })).status).toBe(200);

    expect(await record(booking.guest.guestId)).toEqual({ ...before, name: "" });
    expect(await record(other.guest.guestId)).toEqual(absorbed);
  });

  describe("two people on one contact, and the one its record is named after corrected away", () => {
    const SHARED = "+34600777111";
    const HERS = "+34600777222";
    const stays = (v: Venue) => book(v, "Luis Ortega", SHARED, "22:00");
    const nameSaid = (v: Venue) =>
      db.select({ name: guests.name }).from(guests).where(and(eq(guests.venueId, v.id), eq(guests.phone, SHARED)));
    const left = async (v: Venue) => {
      const { rows } = await db.execute(sql`
        select 'reservations' as held from reservations r where r.venue_id = ${v.id} and r::text ilike '%zubeldia%'
        union all select 'waitlist' from waitlist w where w.venue_id = ${v.id} and w::text ilike '%zubeldia%'
        union all select 'guests' from guests g where g.venue_id = ${v.id} and g::text ilike '%zubeldia%'
        union all select 'guest_audit' from guest_audit a where a.venue_id = ${v.id} and a::text ilike '%zubeldia%'`);
      return rows;
    };

    it.each([
      { how: "both booked with it" },
      { how: "she came from the waitlist", seated: true },
      { how: "its record had no name before her", nameless: true },
      { how: "her name is corrected too", guest: { name: "Ana Zubeldia Ruiz" } },
      { how: "her name was corrected before", first: { name: "Ana Zubeldía" } },
      { how: "she is erased by her contact", byContact: true },
    ])("leaves nothing of her name once she is erased: $how", async ({ seated, nameless, guest, first, byContact }) => {
      const v = await makeVenue();
      await db.update(services).set({ openStart: "00:00", openEnd: "24:00" }).where(eq(services.venueId, v.id));
      if (nameless) await book(v, "", SHARED, "22:00");
      let hers: { id: string; version: number };
      if (seated) {
        const joined = await (await staff(v, "/waitlist", { partySize: 2, guest: { name: "Ana Zubeldia", contact: SHARED } })).json();
        hers = await (await staff(v, `/waitlist/${joined.entries[0].id}/seat`)).json();
      } else hers = await book(v, "Ana Zubeldia", SHARED);
      if (!nameless) await stays(v);
      expect(await nameSaid(v)).toEqual([{ name: "Ana Zubeldia" }]);
      if (first) hers = await (await correct(v, hers, first)).json();

      const saved = await correct(v, hers, { contact: HERS, ...guest });
      expect(saved.status).toBe(200);
      const { guestId } = (await saved.json()).guest;
      const erased = await (await staff(v, "/erasure", { guestId: byContact ? HERS : guestId })).json();

      expect(erased).toMatchObject({ erasedReservations: 1, erasedGuests: 1 });
      expect(await left(v)).toEqual([]);
      expect(await nameSaid(v)).toEqual([{ name: nameless ? "" : "Luis Ortega" }]);
    });

    it("seals the name the record stops saying", async () => {
      const v = await makeVenue();
      const hers = await book(v, "Ana Zubeldia", SHARED);
      await stays(v);

      expect((await correct(v, hers, { contact: HERS })).status).toBe(200);

      const rows = await db.select().from(blockedData).where(eq(blockedData.subjectId, hers.guest.guestId));
      expect(
        rows.map((b) => openSealed(devPrivate, { venueId: v.id, subjectKind: b.subjectKind, subjectId: b.subjectId, reason: b.reason }, b.sealed)),
      ).toMatchObject([{ name: "Ana Zubeldia", phone: SHARED }]);
    });

    it("keeps the name while another booking with that contact says it, and changes nothing then", async () => {
      const v = await makeVenue();
      const his = await stays(v);
      const hers = await book(v, "Ana Zubeldia", SHARED);
      const before = await record(his.guest.guestId);

      expect((await correct(v, hers, { contact: HERS })).status).toBe(200);

      expect(await record(his.guest.guestId)).toEqual(before);
      expect(await db.select().from(blockedData).where(eq(blockedData.subjectId, his.guest.guestId))).toEqual([]);
    });

    it("does not take the name of a merged guest, which undoing the merge takes away", async () => {
      const v = await makeVenue();
      const hers = await book(v, "Ana Zubeldia", SHARED);
      const walter = await book(v, "Walter Gil", "walter@example.com", "22:00");
      expect((await staff(v, `/guests/${walter.guest.guestId}/merge`, { intoGuestId: hers.guest.guestId })).status).toBe(200);

      expect((await correct(v, hers, { contact: HERS })).status).toBe(200);

      expect(await nameSaid(v)).toEqual([{ name: "" }]);
      expect(await record(walter.guest.guestId)).toMatchObject({ name: "Walter Gil" });
    });

    it.each([{ shared: false }, { shared: true }])(
      "takes no name from a booking whose contact an upgrade could not settle (Luis there too: $shared)",
      async ({ shared }) => {
        const v = await makeVenue();
        const hers = await book(v, "Ana Zubeldia", SHARED);
        if (shared) await stays(v);
        // The same last four digits, so migration 0072 cannot tell which of the two merged records a booking is of.
        const walter = await book(v, "Walter Gil", "+34699997111", "22:00");
        expect((await staff(v, `/guests/${walter.guest.guestId}/merge`, { intoGuestId: hers.guest.guestId })).status).toBe(200);
        await upgradeFromBefore0072(v);

        expect((await correct(v, hers, { contact: HERS })).status).toBe(200);
        expect(await nameSaid(v)).toEqual([{ name: "" }]);
        expect((await staff(v, `/guests/${walter.guest.guestId}/unmerge`)).status).toBe(200);
        const erased = await (await staff(v, "/erasure", { guestId: walter.guest.guestId })).json();

        expect(erased).toMatchObject({ erasedReservations: 1, erasedGuests: 1 });
        const { rows } = await db.execute(sql`
          select 'guests' as held from guests g where g.venue_id = ${v.id} and g::text ilike '%walter%'
          union all select 'reservations' from reservations r where r.venue_id = ${v.id} and r::text ilike '%walter%'`);
        expect(rows).toEqual([]);
      },
    );
  });

  it("answers no 500 when a merge of the same two records runs at once", async () => {
    const v = await makeVenue();
    for (let round = 0; round < 6; round++) {
      const booking = await book(v, "Ana García", `+3460055510${round}`);
      const target = await book(v, "Marta Ruiz", `+3460055520${round}`, "22:00");
      const [source, into] =
        round % 2 ? [booking.guest.guestId, target.guest.guestId] : [target.guest.guestId, booking.guest.guestId];

      const [corrected, merged] = await Promise.all([
        correct(v, booking, { contact: `+3460055520${round}` }),
        staff(v, `/guests/${source}/merge`, { intoGuestId: into }),
      ]);

      expect([200, 409]).toContain(corrected.status);
      expect([200, 404, 409]).toContain(merged.status);
      for (const r of [booking, target]) await staff(v, `/reservations/${r.id}/cancel`);
    }
  });

  it("leaves nothing of a party seated from the waitlist once their data is erased", async () => {
    const v = await makeVenue();
    await db.update(services).set({ openStart: "00:00", openEnd: "24:00" }).where(eq(services.venueId, v.id));
    const joined = await staff(v, "/waitlist", { partySize: 2, guest: { name: "Zzwaited Ana", contact: "ana.real@example.com" } });
    expect(joined.status).toBe(201);
    const entryId = (await joined.json()).entries[0].id as string;
    const seatKey = crypto.randomUUID();
    const seat = () => staff(v, `/waitlist/${entryId}/seat`, undefined, "POST", seatKey);
    const seated = await (await seat()).json();
    expect(seated.status, JSON.stringify(seated)).toBe("seated");

    const saved = await correct(v, seated, { contact: "+34600888111" });
    expect(saved.status).toBe(200);
    const { guest } = await saved.json();
    expect((await (await seat()).json()).id).toBe(seated.id);
    const erased = await (await staff(v, "/erasure", { guestId: guest.guestId })).json();

    expect(erased).toMatchObject({ erasedReservations: 1, erasedGuests: 1, possibleMatchesKept: 0 });
    const { rows: clear } = await db.execute(sql`
      select 'waitlist' as held from waitlist w where w::text ~ 'ana.real|Zzwaited|600888111'
      union all select 'reservations' from reservations r where r::text ~ 'ana.real|Zzwaited|600888111'
      union all select 'guests' from guests g where g::text ~ 'ana.real|Zzwaited|600888111'
      union all select 'guest_audit' from guest_audit a where a::text ~ 'ana.real|Zzwaited|600888111'`);
    expect(clear).toEqual([]);
    const rows = await db.select().from(blockedData).where(eq(blockedData.subjectId, entryId));
    expect(
      rows.map((r) => openSealed(devPrivate, { venueId: v.id, subjectKind: r.subjectKind, subjectId: r.subjectId, reason: r.reason }, r.sealed)),
    ).toMatchObject([{ guestName: "Zzwaited Ana", guestContact: "ana.real@example.com" }]);
  });

  it("leaves a booking with the person it was corrected to when the merge that moved it is undone", async () => {
    const v = await makeVenue();
    const [ana, luis] = ["+34600999111", "+34600999222"];
    const own = await book(v, "Ana García", ana);
    const taken = await book(v, "Luis Gil", luis, "21:00");
    const his = await book(v, "Luis Gil", luis, "22:00");
    expect((await staff(v, `/guests/${his.guest.guestId}/merge`, { intoGuestId: own.guest.guestId })).status).toBe(200);
    expect((await correct(v, taken, { name: "Ana García", contact: ana })).status).toBe(200);
    expect((await correct(v, own, { name: "Luis Gil", contact: luis })).status).toBe(200);

    expect((await staff(v, `/guests/${his.guest.guestId}/unmerge`)).status).toBe(200);

    const held = async (id: string) => (await (await staff(v, `/guests/${id}`, undefined, "GET")).json()).reservations.map((r: { id: string }) => r.id);
    expect(await held(own.guest.guestId)).toEqual([taken.id]);
    expect((await held(his.guest.guestId)).sort()).toEqual([his.id, own.id].sort());
  });

  it("is refused on a booking that was erased", async () => {
    const v = await makeVenue();
    const booking = await book(v, "Ana García", "+34600666111");
    expect((await staff(v, "/erasure", { guestId: booking.guest.guestId })).status).toBe(200);
    const read = await (await staff(v, `/reservations/${booking.id}`, undefined, "GET")).json();

    const res = await correct(v, read, { contact: "+34600666222" });

    const body = await res.json();
    // Refused for what the booking is, and not for a field the body may not carry.
    expect([res.status, body.code, body.details]).toEqual([400, "invalid_request", undefined]);
  });

  it("corrects a booking of a demo sandbox, under its cap", async () => {
    const v = await makeVenue();
    const booking = await book(v, "Ana García", "ana@example.com");
    await db.insert(user).values({ id: "sandbox-owner", name: "Owner", email: "owner@example.com", emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
    await db.insert(demoSandboxes).values({ userId: "sandbox-owner", venueId: v.id, normalizedEmail: "owner@example.com" });
    vi.stubEnv("DEMO_MODE", "1");
    try {
      expect((await correct(v, booking, { contact: "ana.g@example.com" })).status).toBe(200);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
