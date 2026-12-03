// A guest contact that is not an email address is never handed to the mail provider.
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

const mail = vi.hoisted(() => [] as string[]);

vi.mock("../src/lib/mailer", async (original) => ({
  ...(await original<typeof import("../src/lib/mailer")>()),
  sendEmail: async (_key: string, _from: string, to: string) => {
    mail.push(to);
  },
}));

import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { sentEmails, services, tables, venues } from "../src/db/schema";
import { notifyReservation } from "../src/lib/notifications";
import { createReservation } from "../src/lib/reservations";
import { saturdayAhead } from "./dates";

const VENUE = "mail-recipient";

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
  await db.insert(venues).values({ id: VENUE, timezone: "Europe/Madrid", notificationsEnabled: true, resendApiKey: "re_test", fromEmail: "venue@example.invalid" });
  await db.insert(services).values({ venueId: VENUE, name: "dinner", openStart: "19:00", openEnd: "23:00" });
  await db.insert(tables).values(["a", "b"].map((id) => ({ id: `${VENUE}-${id}`, venueId: VENUE, name: id, seats: 4 })));
});

describe("who a reservation email goes to", () => {
  it.each([
    ["a phone number", "+34 600 123 456", []],
    ["an email address", "guest@example.com", ["guest@example.com", "guest@example.com"]],
  ])("with %s as the contact", async (_label, contact, expected) => {
    const table = expected.length > 0 ? "a" : "b";
    const created = await createReservation(
      db,
      VENUE,
      { date: saturdayAhead(), time: "21:00", durationMinutes: 120, partySize: 2, tableIds: [`${VENUE}-${table}`], guestContact: contact },
      `k-${table}`,
    );
    if (!created.ok) throw new Error("create failed");
    mail.length = 0;
    await notifyReservation(db, VENUE, created.id, created.version, "confirmation");
    await notifyReservation(db, VENUE, created.id, created.version, "cancellation");
    expect(mail).toEqual(expected);
    const rows = await db.select().from(sentEmails).where(sql`${sentEmails.reservationId} = ${created.id}`);
    expect(rows).toHaveLength(expected.length);
  });
});
