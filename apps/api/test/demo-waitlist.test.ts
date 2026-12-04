// The public waitlist in a hosted demo sandbox (ADR-0022, decision 8d). The mail provider is stubbed at `fetch`, so
// the recipients asserted here are the ones a request to it would name. `Date` is faked: nothing depends on when this runs.
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.PUBLIC_CHALLENGE_SECRET = "test-secret-for-the-demo-waitlist";
  process.env.PUBLIC_POW_DIFFICULTY = "0";
  process.env.WIDGET_ADDRESS = "book.example.com";
  process.env.RESEND_API_KEY = "re_operator";
  process.env.RESEND_FROM_EMAIL = "operator@opencovers.test";
});

import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { user, venues, waitlist } from "../src/db/schema";
import { provisionSandbox } from "../src/demo/provision";
import { DEMO_TEMPLATE, nightAhead } from "../src/demo/template";
import { addKey } from "../src/lib/api-keys";
import { listByNights } from "../src/lib/reservations";
import { solve } from "../src/lib/public-challenge";
import { addDays, toTimestamp } from "../src/lib/time";
import { challengeFor, join } from "./waitlist-helpers";

const { timezone } = DEMO_TEMPLATE.venue;
const OWNER = "owner.of.the.sandbox@example.com";
const STRANGER = "someone.else@example.org";

let outbox: { to: string[]; from: string; subject: string }[] = [];

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  outbox = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-12T11:00:00Z"));
  vi.stubEnv("DEMO_MODE", "1");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).toBe("https://api.resend.com/emails");
    outbox.push(JSON.parse(String(init.body)));
    return new Response("{}", { status: 200 });
  });
  await db.execute(
    sql`TRUNCATE TABLE demo_sandbox, account, session, verification, "user", venue_memberships, sent_emails, waitlist, waitlist_links, events, tombstones, idempotency_keys, table_allocations, reservations, guests, guest_audit, self_service_links, grants, api_keys, services, tables, floor_items, webhook_endpoints, venue_online_booking, venues, invitations, guest_blocklist RESTART IDENTITY CASCADE`,
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function sandbox() {
  const id = crypto.randomUUID();
  await db.insert(user).values({ id, name: "V", email: OWNER, emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
  const { venueId, bookingKey } = await provisionSandbox(db, id);
  // A visitor can store their own sender and key. Neither is used.
  await db.update(venues).set({ resendApiKey: "re_visitor", fromEmail: "visitor@evil.test" }).where(eq(venues.id, venueId));
  const apikey = `demo-waitlist-${id}`;
  await addKey(db, apikey, "demo-waitlist", [venueId], "admin");
  const staff = (method: string, path: string, body?: unknown) =>
    app.request(`/v1/venues/${venueId}${path}`, {
      method,
      headers: { apikey, "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { venueId, bookingKey: bookingKey!, staff };
}

// Sends run after the answer. This gives them, and any that should not happen, the time to arrive.
const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

const recipients = () => outbox.flatMap((m) => m.to);

describe("the public waitlist in a demo sandbox mails only the sandbox owner", () => {
  it("through the join, the lost-link resend, the seat, and every write after it", async () => {
    const { venueId, bookingKey, staff } = await sandbox();
    const night = nightAhead(DEMO_TEMPLATE, 0);
    const fullDay = nightAhead(DEMO_TEMPLATE, DEMO_TEMPLATE.fullDay.day);
    await settle();
    // Building the sandbox sends nothing.
    expect(outbox).toEqual([]);

    const config = await (await app.request(`/v1/public/${bookingKey}`)).json();
    expect(config).toMatchObject({ currentNight: night, waitlistEnabled: true });

    const publicJoin = async (contact: string) => {
      // The form check reads the real clock, whatever `Date` says.
      const challenge = challengeFor(bookingKey, vi.getRealSystemTime() - 10_000);
      const res = await join(bookingKey, { date: fullDay, partySize: 2, guest: { name: "Visitante", contact }, challenge, solution: solve(challenge) });
      expect(res.status).toBe(200);
    };
    await publicJoin(STRANGER);
    await settle();
    expect(outbox).toEqual([]);
    await publicJoin(OWNER);
    await settle();
    expect(recipients()).toEqual([OWNER]);
    expect(outbox[0]!.subject).toContain("lista de espera");

    const resend = async (email: string) => {
      const res = await app.request(`/v1/public/${bookingKey}/self-service/resend`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
      expect(res.status).toBe(202);
    };
    await resend(STRANGER);
    await resend(OWNER);
    await settle();
    expect(recipients()).toEqual([OWNER]);

    // The full day arrives. The staff cancel the event that filled the lunch and seat both guests.
    vi.setSystemTime(toTimestamp(fullDay, "13:00", timezone));
    outbox = [];
    const lunch = (await listByNights(db, venueId, fullDay, addDays(fullDay, 1))).find((r) => r.time === DEMO_TEMPLATE.fullDay.times[0])!;
    expect((await staff("POST", `/reservations/${lunch.id}/cancel`)).status).toBe(200);
    await settle();
    expect(recipients()).not.toContain(lunch.guestContact);

    expect((await staff("POST", "/waitlist", { partySize: 2, guest: { name: "De la puerta", contact: STRANGER } })).status).toBe(201);
    const entries = (await db.select().from(waitlist).where(eq(waitlist.venueId, venueId))).filter(
      (e) => e.guestContact === STRANGER || e.guestContact === OWNER,
    );
    expect(entries.map((e) => [e.source === "widget", e.guestContact]).sort()).toEqual([
      [false, STRANGER],
      [true, OWNER],
      [true, STRANGER],
    ]);
    for (const entry of entries) {
      outbox = [];
      const res = await staff("POST", `/waitlist/${entry.id}/seat`);
      expect(res.status).toBe(200);
      const seated = (await res.json()) as { id: string };
      await settle();
      // The owner's seat sends their confirmation and the venue's notice. A stranger's sends the notice alone.
      expect(recipients(), entry.guestContact).toEqual(entry.guestContact === OWNER ? [OWNER, OWNER] : [OWNER]);
      outbox = [];
      expect((await staff("POST", `/reservations/${seated.id}/modify`, { partySize: 3 })).status).toBe(200);
      await resend(entry.guestContact);
      await settle();
      expect(recipients().filter((to) => to !== OWNER)).toEqual([]);
      expect(outbox.every((m) => m.from === "operator@opencovers.test")).toBe(true);
    }
  });
});
