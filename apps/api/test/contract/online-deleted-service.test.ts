// A deleted service stays in the online `services` list (`venue.deleteService`). A save that does not send the list is
// not refused for it, a list that is sent is still checked, and the name opens no hour.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { daysAhead, newVenue, request, type Venue } from "./kit";

const DINNER = { name: "dinner", openStart: "20:00", openEnd: "23:00" };
const LUNCH = { name: "lunch", openStart: "13:00", openEnd: "16:00" };
const DATE = daysAhead(7);

const save = (venue: Venue, body: Record<string, unknown>) => venue.asAdmin("/online-booking", { method: "PUT", body });
const remove = (venue: Venue, name: string) => venue.asAdmin(`/services/${name}`, { method: "DELETE" });
const settings = async (venue: Venue) => (await venue.asAdmin("/online-booking")).body;
const answer = (res: { status: number; body: any }) => ({ status: res.status, code: res.body.code });

/** Online booking on with `chosen`, and dinner deleted afterwards. */
async function withDeletedDinner(chosen: string[]) {
  const venue = await newVenue({ services: [DINNER, LUNCH], tables: [{ id: "t1", name: "T1", seats: 4 }] });
  const on = await save(venue, { enabled: true, privacyNoticeUrl: "https://casa.example/privacy", services: chosen });
  expect(on.status).toBe(200);
  expect((await remove(venue, "dinner")).status).toBe(200);
  return { venue, path: `/v1/public/${on.body.bookingKey as string}` };
}

describe("online booking with a deleted service in its list", () => {
  it("saves another setting when the save does not send the list", async () => {
    const { venue } = await withDeletedDinner(["dinner", "lunch"]);

    const res = await save(venue, { leadTimeMinutes: 45 });

    expect(answer(res)).toEqual({ status: 200, code: undefined });
    expect(await settings(venue)).toMatchObject({ enabled: true, leadTimeMinutes: 45, services: ["dinner", "lunch"] });
  });

  it("turns online booking off when every chosen service was deleted", async () => {
    const { venue } = await withDeletedDinner(["dinner"]);

    const res = await save(venue, { enabled: false });

    expect(answer(res)).toEqual({ status: 200, code: undefined });
    expect((await settings(venue)).enabled).toBe(false);
  });

  it("does not turn online booking on, or keep a save while on, with only deleted names", async () => {
    const { venue } = await withDeletedDinner(["dinner"]);

    const whileOn = await save(venue, { leadTimeMinutes: 45 });
    expect((await save(venue, { enabled: false })).status).toBe(200);
    const turnOn = await save(venue, { enabled: true });

    const incomplete = { status: 409, code: "online_booking_incomplete" };
    expect([answer(whileOn), answer(turnOn)]).toEqual([incomplete, incomplete]);
    expect(await settings(venue)).toMatchObject({ enabled: false, leadTimeMinutes: 0 });
  });

  it("still refuses a list that is sent with a name the venue does not have", async () => {
    const { venue } = await withDeletedDinner(["dinner", "lunch"]);
    const before = await settings(venue);

    for (const services of [["dinner"], ["dinner", "lunch"], ["never"]]) {
      expect(answer(await save(venue, { services }))).toEqual({ status: 400, code: "invalid_request" });
    }

    expect(await settings(venue)).toEqual(before);
  });

  it("opens no hour online for the deleted name", async () => {
    // Lunch exists and was not chosen, so nothing at all is bookable online.
    const { venue, path } = await withDeletedDinner(["dinner"]);
    const { challenge } = (await request(path)).body;
    const solves = (counter: number) =>
      createHash("sha256").update(`${challenge.nonce}:${counter}`).digest().readUInt32BE(0) >>> (32 - challenge.difficulty) === 0;
    let counter = 0;
    while (!solves(counter)) counter += 1;
    // The engine refuses a challenge answered within 3 seconds of being issued.
    await new Promise((resolve) => setTimeout(resolve, 3_200));

    const availability = (await request(`${path}/availability?date=${DATE}&partySize=2`)).body;
    const days = (await request(`${path}/days?from=${DATE}&days=7&partySize=2`)).body.days as { status: string }[];
    const create = await request(`${path}/reservations`, {
      body: { date: DATE, time: "20:00", partySize: 2, guest: { name: "Ada", contact: "ada@example.com" }, challenge, solution: String(counter) },
    });

    expect(availability.times).toEqual([]);
    expect(days.map((d) => d.status)).toEqual(Array(7).fill("closed"));
    expect(answer(create)).toEqual({ status: 400, code: "outside_hours" });
    expect((await venue.asAdmin(`/agenda?date=${DATE}`)).body.reservations).toEqual([]);
  });

  it("can be turned off and saved after one person chooses the service while another deletes it", async () => {
    // The first round is in order: sent at once, the delete can win every time and leave no stale name.
    for (const atOnce of [false, true, true, true, true]) {
      const venue = await newVenue({ services: [DINNER, LUNCH], tables: [] });
      const choose = () => save(venue, { services: ["dinner"] });
      const drop = () => remove(venue, "dinner");

      const [chosen, deleted] = atOnce ? await Promise.all([choose(), drop()]) : [await choose(), await drop()];

      // The choice is taken or refused, depending on which came first. Both leave settings that save.
      expect([200, 400]).toContain(chosen.status);
      expect(deleted.status).toBe(200);
      expect(answer(await save(venue, { enabled: false, leadTimeMinutes: 30 }))).toEqual({ status: 200, code: undefined });
      expect(answer(await save(venue, { services: ["lunch"] }))).toEqual({ status: 200, code: undefined });
    }
  });
});
