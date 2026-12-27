// C61: no text a guest sends holds a NUL (U+0000), which PostgreSQL cannot store.
import { createHash, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { daysAhead, newVenue, request, type Reply, type Venue } from "./kit";

const NUL = "\u0000";
const date = daysAhead(10);
let venue: Venue;
let publicPath: string;

const solves = (nonce: string, counter: number, difficulty: number) =>
  BigInt(`0x${createHash("sha256").update(`${nonce}:${counter}`).digest("hex")}`) >> BigInt(256 - difficulty) === 0n;

/** One solved challenge for each case, old enough for the engine's 3-second minimum. */
let proofs: { challenge: unknown; solution: string }[];

beforeAll(async () => {
  venue = await newVenue({
    services: [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }],
    tables: [{ id: "1", name: "T1", seats: 4 }],
  });
  const online = await venue.asAdmin("/online-booking", {
    method: "PUT",
    body: { enabled: true, privacyNoticeUrl: "https://casa.example/privacy" },
  });
  expect(online.status, JSON.stringify(online.body)).toBe(200);
  publicPath = `/v1/public/${online.body.bookingKey}`;
  proofs = await Promise.all(
    [1, 2, 3].map(async () => {
      const { challenge } = (await request(publicPath)).body;
      let counter = 0;
      while (!solves(challenge.nonce, counter, challenge.difficulty)) counter += 1;
      return { challenge, solution: String(counter) };
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 3_200));
});

const guest = { name: "Nuria Sol", contact: "nuria.sol@example.com" };
const booking = (time: string, proof: number, body: Record<string, unknown> = {}) => ({ date, time, partySize: 2, guest, ...proofs[proof], ...body });
const agenda = async () => (await venue.get(`/agenda?date=${date}`)).body.reservations;

function refused(reply: Reply) {
  expect({ status: reply.status, code: reply.body.code, details: reply.body.details }).toEqual({ status: 400, code: "invalid_request", details: undefined });
}

describe("a NUL in what a guest writes", () => {
  it("refuses a booking whatever text holds it, writes nothing, and takes the same key once it is gone", async () => {
    const idempotencyKey = randomUUID();
    const send = (body: Record<string, unknown>) => request(`${publicPath}/reservations`, { body: booking("20:00", 0, body), idempotencyKey });
    for (const body of [
      { commentary: `Mesa${NUL} tranquila` },
      // JSON writes the backslash as two, so three stand before the escape of the NUL.
      { commentary: `Mesa\\${NUL} tranquila` },
      { guest: { ...guest, name: `Nuria${NUL}` } },
      { guest: { ...guest, contact: `nuria${NUL}@example.com` } },
    ]) {
      refused(await send(body));
    }
    expect(await agenda()).toEqual([]);
    const booked = await send({});
    expect(booked.status, JSON.stringify(booked.body)).toBe(200);
  });

  it("refuses a change of the note and leaves the booking as it was", async () => {
    const odd = 'Año 🥜 \\u0000 "comillas"\nsegunda línea';
    const created = await request(`${publicPath}/reservations`, { body: booking("22:00", 1, { commentary: odd }) });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body.reservation.commentary).toBe(odd);
    const headers = { "X-Self-Service-Token": created.body.selfServiceToken };
    refused(await request("/v1/public/self-service/modify", { headers, body: { version: 1, commentary: `a${NUL}b` } }));
    expect((await request("/v1/public/self-service", { headers })).body).toMatchObject({ version: 1, commentary: odd });
  });

  it("refuses a waitlist join and a request for a lost link", async () => {
    const join = (who: typeof guest) => request(`${publicPath}/waitlist`, { body: { date, partySize: 2, guest: who, ...proofs[2] } });
    for (const bad of [{ ...guest, name: `Nuria${NUL}` }, { ...guest, contact: `nuria${NUL}@example.com` }]) {
      refused(await join(bad));
    }
    // This venue sends no email, so its waitlist is closed. Getting that far shows the NUL was the only fault.
    expect((await join(guest)).body.code).toBe("waitlist_unavailable");
    refused(await request(`${publicPath}/self-service/resend`, { body: { email: `nuria${NUL}@example.com` } }));
  });
});

// The widget checks the same number before sending (apps/widget/test/guest-limits.test.ts reads it from openapi.yaml).
it("takes an email of 254 characters and refuses one of 255 (C51)", async () => {
  const ask = (length: number) => request(`${publicPath}/self-service/resend`, { body: { email: "@example.com".padStart(length, "n") } });
  expect((await ask(254)).status).toBe(202);
  refused(await ask(255));
});
