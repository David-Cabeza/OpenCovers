// The mail provider request has a time limit, and a retry cannot send a second mail (ADR-0056). The provider here is
// Resend as https://resend.com/docs/dashboard/emails/idempotency-keys describes it, with the refusals that a test against
// it got (resend-answers.ts).
import { setTimeout as sleep } from "node:timers/promises";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { sentEmails, services, tables, venues } from "../src/db/schema";
import { sendEmail } from "../src/lib/mailer";
import { notifyReservation } from "../src/lib/notifications";
import { createReservation } from "../src/lib/reservations";
import { resendRefuses } from "./resend-answers";

type Fault =
  /** The request does not reach the provider and nothing answers. */
  | "never arrives"
  /** The provider takes the mail and its answer is lost. */
  | "answer lost"
  /** The provider takes a while to take the mail. */
  | "slow"
  /** Another request with the same key is still being handled. */
  | "in flight"
  /** An error status whose body never comes. */
  | "body lost"
  /** A refusal that Resend was seen to give. It does not use up the key. */
  | "wrongTo"
  | "wrongFrom"
  | "wrongKey"
  /** A refusal for another reason, and the key counts as used, which the documentation does not rule out. */
  | 422
  | 500;

const silence = (signal?: AbortSignal | null) =>
  new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));

const refusal = (status: number, name: string) => new Response(JSON.stringify({ statusCode: status, name }), { status });

/** `faults` says how each request in turn goes wrong. A request past the end of it is answered. */
function fakeProvider(...faults: (Fault | undefined)[]) {
  const used = new Map<string, { body: string; taken: boolean }>();
  const requests: { key: string | undefined; body: string }[] = [];
  const mails: { to: string[]; attachments?: unknown[] }[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: { headers: Record<string, string>; body: string; signal?: AbortSignal }) => {
    const key = init.headers["Idempotency-Key"];
    const { body, signal } = init;
    requests.push({ key, body });
    const fault = faults.shift();
    if (fault === "never arrives") return silence(signal);
    if (fault === "in flight") return refusal(409, "concurrent_idempotent_requests");
    if (fault === "body lost") {
      const stream = new ReadableStream({
        start: (controller) => signal?.addEventListener("abort", () => controller.error(signal.reason)),
      });
      return new Response(stream, { status: 500 });
    }
    if (fault === "wrongTo" || fault === "wrongFrom" || fault === "wrongKey") return resendRefuses[fault]();
    const known = key === undefined ? undefined : used.get(key);
    if (known) {
      if (!known.taken) return refusal(409, "concurrent_idempotent_requests");
      if (known.body !== body) return resendRefuses.keyWithOtherBody();
    } else {
      const entry = { body, taken: false };
      if (key !== undefined) used.set(key, entry);
      if (typeof fault === "number") {
        entry.taken = true;
        return refusal(fault, "refused");
      }
      if (fault === "slow") await sleep(300);
      mails.push(JSON.parse(body));
      entry.taken = true;
    }
    if (fault === "answer lost") return silence(signal);
    return new Response(JSON.stringify({ id: "mail" }), { status: 200 });
  });
  return { requests, mails };
}

/** Cuts the time limit of each attempt, and returns the spy that saw what the mailer asked for. */
function shortLimit() {
  const real = AbortSignal.timeout.bind(AbortSignal);
  return vi.spyOn(AbortSignal, "timeout").mockImplementation(() => real(100));
}

const within = <T>(work: Promise<T>) => Promise.race([work.then(() => "settled"), sleep(8000, "still waiting")]);

let venueCount = 0;

/** A booking with a guest to write to, at a venue with email on. Returns how to send and count its confirmation. */
async function booking() {
  const venueId = `mail-limit-${++venueCount}`;
  await db.insert(venues).values({
    id: venueId,
    timezone: "Europe/Madrid",
    notificationsEnabled: true,
    resendApiKey: "re_test",
    fromEmail: "venue@example.invalid",
  });
  await db.insert(services).values({ venueId, name: "dinner", openStart: "19:00", openEnd: "23:00" });
  await db.insert(tables).values({ id: "1", venueId, name: "T1", seats: 2 });
  const res = await createReservation(
    db,
    venueId,
    { date: "2027-03-12", time: "21:00", durationMinutes: 120, partySize: 2, tableIds: ["1"], guestContact: "guest@example.com" },
    `${venueId}-k`,
  );
  if (!res.ok) throw new Error(`create failed: ${res.code}`);
  return {
    confirm: () => notifyReservation(db, venueId, res.id, res.version, "confirmation"),
    recorded: async () => (await db.select().from(sentEmails).where(eq(sentEmails.venueId, venueId))).length,
  };
}

const send = (attachments: { filename: string; content: string }[] = []) =>
  sendEmail("re_test", "venue@example.invalid", "guest@example.com", "subject", "text", "<p>text</p>", attachments);

const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE sent_emails, waitlist, events, tombstones, idempotency_keys, table_allocations, reservations, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a mail request that gets no answer", () => {
  it.each(["never arrives", "answer lost"] as const)(
    "is cut after 10 seconds and sent again, so the guest gets one mail (%s)",
    async (fault) => {
      const limit = shortLimit();
      const provider = fakeProvider(fault);
      const mail = await booking();

      expect(await within(mail.confirm())).toBe("settled");

      expect(limit).toHaveBeenCalledWith(10_000);
      expect(provider.mails).toHaveLength(1);
      expect(provider.requests).toHaveLength(2);
      expect(provider.requests[1]).toEqual(provider.requests[0]);
      expect(await mail.recorded()).toBe(1);
    },
  );

  it("fails after three attempts, records nothing as sent, and can be sent later", async () => {
    shortLimit();
    const log = quiet();
    const provider = fakeProvider("never arrives", "never arrives", "never arrives");
    const mail = await booking();

    expect(await within(mail.confirm())).toBe("settled");

    expect(provider.requests).toHaveLength(3);
    expect(provider.mails).toHaveLength(0);
    expect(await mail.recorded()).toBe(0);
    expect(log).toHaveBeenCalledWith("notification confirmation failed", expect.anything());

    await mail.confirm();
    expect(provider.mails).toHaveLength(1);
    expect(await mail.recorded()).toBe(1);
  });

  it("is cut while its answer's body is still coming", async () => {
    shortLimit();
    const provider = fakeProvider("body lost");

    expect(await within(send())).toBe("settled");

    expect(provider.requests).toHaveLength(2);
    expect(provider.mails).toHaveLength(1);
  });
});

describe("one mail for one reservation, kind and version", () => {
  it("is sent again when the provider says the key is still in flight", async () => {
    const provider = fakeProvider("in flight");
    const mail = await booking();

    await mail.confirm();

    expect(provider.requests).toHaveLength(2);
    expect(provider.mails).toHaveLength(1);
    expect(await mail.recorded()).toBe(1);
  });

  it("is delivered once when it is asked for twice at the same time", async () => {
    const log = quiet();
    const provider = fakeProvider("slow");
    const mail = await booking();

    await Promise.all([mail.confirm(), mail.confirm()]);

    expect(provider.mails).toHaveLength(1);
    expect(await mail.recorded()).toBe(1);
    expect(log).not.toHaveBeenCalled();
  });

  it("is delivered once, and then recorded, when it is asked for again after every answer was lost", async () => {
    shortLimit();
    quiet();
    const provider = fakeProvider("answer lost", "answer lost", "answer lost");
    const mail = await booking();
    expect(await within(mail.confirm())).toBe("settled");
    expect(await mail.recorded()).toBe(0);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 60_000);
    await mail.confirm();

    expect(provider.mails).toHaveLength(1);
    expect(await mail.recorded()).toBe(1);
  });
});

describe("a refusal that Resend gives", () => {
  it.each([
    ["wrongTo", 422, "Invalid `to` field", 2],
    ["wrongFrom", 422, "Invalid `from` field", 2],
    ["wrongKey", 401, "API key is invalid", 1],
  ] as const)("%s: records nothing, and the same mail leaves once it is corrected", async (fault, status, message, requests) => {
    const log = quiet();
    // A 422 is asked again without the calendar file, in case that was the reason.
    const provider = fakeProvider(...Array.from({ length: requests }, () => fault));
    const mail = await booking();

    await mail.confirm();

    expect(provider.requests).toHaveLength(requests);
    expect(provider.mails).toHaveLength(0);
    expect(await mail.recorded()).toBe(0);
    const logged = log.mock.calls.flat().map(String).join(" ");
    expect(logged).toContain(`Resend ${status}`);
    expect(logged).toContain(message);

    await mail.confirm();
    expect(provider.requests.at(-1)!.key).toBe(provider.requests[0]!.key);
    expect(provider.mails).toHaveLength(1);
    expect(await mail.recorded()).toBe(1);
  });
});

describe("the key of a request", () => {
  it("is new for every other mail", async () => {
    const provider = fakeProvider();

    await send();
    await send();

    const [first, second] = provider.requests.map((r) => r.key);
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
    expect(provider.mails).toHaveLength(2);
  });

  it("changes when the mail is sent again without its attachments", async () => {
    const provider = fakeProvider(422);

    await send([{ filename: "reserva.ics", content: "QkVHSU4=" }]);

    const [first, second] = provider.requests.map((r) => r.key);
    expect(first).toBeTruthy();
    expect(second).not.toBe(first);
    expect(provider.mails).toHaveLength(1);
    expect(provider.mails[0]!.attachments).toBeUndefined();
  });

  it("is not sent again after any other refusal", async () => {
    const provider = fakeProvider(500);

    await expect(send()).rejects.toThrow("Resend 500");

    expect(provider.requests).toHaveLength(1);
  });
});
