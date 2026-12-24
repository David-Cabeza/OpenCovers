// C94: `PUT /config` and `POST /erasure` refuse a body they do not fully understand, name what was wrong and never the
// value sent, and change nothing.
import { describe, expect, it } from "vitest";
import { daysAhead, newVenue, type Reply, type Venue } from "./kit";

const DATE = daysAhead(5);
const CONTACT = "secret-guest@example.com";
const SENT = "sent-value-9137";

const seed = () =>
  newVenue({
    services: [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }],
    tables: ["1", "2", "3"].map((id) => ({ id, name: `T${id}`, seats: 2 })),
    config: { leadTimeMinutes: 30, turnTimes: [{ upTo: 4, minutes: 90 }], blockedDates: [{ from: daysAhead(60), to: daysAhead(61) }] },
  });

const putConfig = (venue: Venue, body: unknown) => venue.asAdmin("/config", { method: "PUT", body });
const getConfig = async (venue: Venue) => (await venue.get<Record<string, any>>("/config")).body;
const erase = (venue: Venue, body?: unknown) => venue.asAdmin("/erasure", { method: "POST", body });

function expectNamed(res: Reply, fields: string[]) {
  expect(res.status).toBe(400);
  expect(res.body).toMatchObject({ code: "invalid_request", retryable: false });
  expect(res.body.details.fields.map((f: { path: string; problem: string }) => `${f.path}:${f.problem}`)).toEqual(fields);
  expect(JSON.stringify(res.body)).not.toContain(SENT);
}

describe("a query parameter", () => {
  const SENT_QUERIES: [string, string, string[]][] = [
    ["a parameter it does not take", `dryRun=${SENT}`, ["dryRun:unknown"]],
    ["a parameter with no value", "preview", ["preview:unknown"]],
    ["two parameters", "a=1&b=2", ["a:unknown", "b:unknown"]],
    ["a name that is not an identifier", "dry-run=true", ["?:unknown"]],
    ["a parameter named __proto__", "__proto__=1", ["__proto__:unknown"]],
  ];

  it.each(SENT_QUERIES)("refuses %s on a good erasure and a good save, and changes nothing", async (_, query, fields) => {
    const venue = await seed();
    const res = await venue.post("/reservations", { date: DATE, time: "21:00", partySize: 2, guest: { name: "Ana", contact: CONTACT } });
    const state = async () => ({
      config: await getConfig(venue),
      reservation: (await venue.get(`/reservations/${res.body.id}`)).body,
      events: (await venue.get("/events")).body,
    });
    const before = await state();
    expectNamed(await venue.asAdmin(`/erasure?${query}`, { method: "POST", body: { guestId: res.body.guest.guestId } }), fields);
    expectNamed(await venue.asAdmin(`/config?${query}`, { method: "PUT", body: { leadTimeMinutes: 120 } }), fields);
    expect(await state()).toEqual(before);
  });

  it("says a name it does not repeat is unrecognized", async () => {
    const venue = await seed();
    const inBody = await putConfig(venue, { "retention-days": 90 });
    expect(inBody.body.message).toBe("Unrecognized field, its name is not repeated here: ?");
    const res = await venue.asAdmin("/erasure?dry%20run=1", { method: "POST", body: { principal: "nobody" } });
    expect(res.body.message).toBe("Unrecognized query parameter, its name is not repeated here: ?");
  });
});

describe("PUT /config", () => {
  const REFUSED: [string, Record<string, unknown>, string[]][] = [
    ["a name cut short", { slotInterval: SENT }, ["slotInterval:unknown"]],
    ["a name in another case", { LeadTimeMinutes: SENT }, ["LeadTimeMinutes:unknown"]],
    ["a name in snake case", { lead_time_minutes: SENT }, ["lead_time_minutes:unknown"]],
    ["a name one letter off", { noticeAdress: SENT }, ["noticeAdress:unknown"]],
    ["a name that is not an identifier", { [`${SENT}@example.com`]: 1 }, ["?:unknown"]],
    ["a good field beside an unknown one", { leadTimeMinutes: 120, leadTime: SENT }, ["leadTime:unknown"]],
    ["a good field beside a bad value", { leadTimeMinutes: 120, overbookingCeiling: SENT }, ["overbookingCeiling:invalid"]],
    ["an unknown field in a turn time", { turnTimes: [{ upTo: 2, minutes: 90, minute: SENT }] }, ["turnTimes.0.minute:unknown"]],
    [
      "an unknown field in the second blocked range",
      { blockedDates: [DATE, { from: DATE, to: DATE, until: SENT }] },
      ["blockedDates.1.until:unknown"],
    ],
    ["an unknown field in capabilities", { capabilities: { enforcesEnable: SENT } }, ["capabilities.enforcesEnable:unknown"]],
    ["a setting nested in a read-only object", { emailDefault: { notificationsChoice: SENT } }, ["emailDefault.notificationsChoice:unknown"]],
    ["an unknown field in a warning", { warnings: [{ text: SENT }] }, ["warnings.0.text:unknown"]],
    ["a number as text", { leadTimeMinutes: "60" }, ["leadTimeMinutes:invalid"]],
    ["a negative number", { lastSeatingOffsetMinutes: -1 }, ["lastSeatingOffsetMinutes:invalid"]],
    ["a null where none is taken", { noticeAddress: null }, ["noticeAddress:invalid"]],
    ["a switch as text", { notificationsEnabled: SENT }, ["notificationsEnabled:invalid"]],
    ["a sender that is not text", { fromEmail: 5 }, ["fromEmail:invalid"]],
    ["a turn time out of range", { turnTimes: [{ upTo: 2, minutes: 1 }] }, ["turnTimes:invalid"]],
    ["a retention period out of range", { leadTimeMinutes: 120, retentionDays: 2 }, ["retentionDays:invalid"]],
    ["a blocking period out of range", { leadTimeMinutes: 120, blockingYears: 40 }, ["blockingYears:invalid"]],
  ];

  it.each(REFUSED)("refuses %s and saves nothing", async (_, body, fields) => {
    const venue = await seed();
    const before = await getConfig(venue);
    expectNamed(await putConfig(venue, body), fields);
    expect(await getConfig(venue)).toEqual(before);
  });

  it("takes back the whole configuration it read, and the whole answer of a save", async () => {
    const venue = await seed();
    const read = await getConfig(venue);
    const saved = await putConfig(venue, read);
    expect(saved.status).toBe(200);
    expect(saved.body).toHaveProperty("warnings");
    expect((await putConfig(venue, saved.body)).status).toBe(200);
    expect(await getConfig(venue)).toEqual(read);
  });

  it("ignores any value of a read-only field", async () => {
    const venue = await seed();
    const before = await getConfig(venue);
    const res = await putConfig(venue, { contractVersion: "0", mailSender: 1, dietaryEnabled: null, resendConfigured: "no" });
    expect(res.status).toBe(200);
    expect(await getConfig(venue)).toEqual(before);
  });
});

describe("POST /erasure", () => {
  async function booked() {
    const venue = await seed();
    const res = await venue.post("/reservations", { date: DATE, time: "21:00", partySize: 2, guest: { name: "Ana", contact: CONTACT } });
    expect(res.status).toBe(200);
    const state = async () => ({
      reservation: (await venue.get(`/reservations/${res.body.id}`)).body,
      events: (await venue.get("/events")).body,
    });
    return { venue, guestId: res.body.guest.guestId as string, state, before: await state() };
  }

  const REFUSED: [string, (guestId: string) => unknown, string[]][] = [
    ["nothing to erase", () => ({}), ["guestId:missing"]],
    ["only the venue", () => ({ venueId: SENT }), ["venueId:unknown"]],
    ["a misspelled guestId", () => ({ guestID: SENT }), ["guestID:unknown"]],
    ["a good guestId beside an unknown field", (guestId) => ({ guestId, dryRun: SENT }), ["dryRun:unknown"]],
    ["a good principal beside an unknown field", () => ({ principal: "writer", guest: SENT }), ["guest:unknown"]],
    ["a guestId and a principal", (guestId) => ({ guestId, principal: "writer" }), ["guestId:invalid", "principal:invalid"]],
    ["an empty guestId", () => ({ guestId: "" }), ["guestId:invalid"]],
    ["a blank principal", () => ({ principal: "  " }), ["principal:invalid"]],
    ["a guestId beside an empty principal", (guestId) => ({ guestId, principal: "" }), ["principal:invalid"]],
    ["a null principal beside a guestId", (guestId) => ({ guestId, principal: null }), ["principal:invalid"]],
    ["a list of guest ids", (guestId) => ({ guestId: [guestId] }), ["guestId:invalid"]],
  ];

  it.each(REFUSED)("refuses %s and erases nothing", async (_, body, fields) => {
    const { venue, guestId, state, before } = await booked();
    expectNamed(await erase(venue, body(guestId)), fields);
    expect(await state()).toEqual(before);
  });

  it("erases by guestId alone", async () => {
    const { venue, guestId } = await booked();
    const res = await erase(venue, { guestId });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ erasedGuests: 1, erasedReservations: 1 });
  });
});
