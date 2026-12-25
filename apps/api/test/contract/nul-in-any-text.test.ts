// C61: PostgreSQL cannot store a NUL (U+0000), so no route takes one, in any text of its request. The routes and their
// texts come from docs/contract/openapi.yaml, so a new route is asked too from the day it is documented, and a route
// that is not documented fails test/contract-routes.test.ts.
import { beforeAll, describe, expect, it } from "vitest";
import { asStaff, daysAhead, newVenue, request, type RequestOptions } from "./kit";
import { operations, sample, withTextIn, type Operation } from "./openapi";

const NUL = "a\u0000b";
/** The path parameters that name something of the venue. Any other gets a value that names nothing. */
const ids: Record<string, string> = {};

beforeAll(async () => {
  const venue = await newVenue({
    services: [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }],
    tables: [{ id: "1", name: "T1", seats: 4 }],
  });
  const online = await venue.asAdmin("/online-booking", {
    method: "PUT",
    body: { enabled: true, privacyNoticeUrl: "https://casa.example/privacy" },
  });
  const guest = { name: "Nuria Sol", contact: "nuria.sol@example.com" };
  const booked = await venue.post("/reservations", { date: daysAhead(10), time: "20:00", partySize: 2, guest });
  const known = (await venue.asAdmin("/guests")).body.guests[0];
  Object.assign(ids, { venueId: venue.id, bookingKey: online.body.bookingKey, reservationId: booked.body.id, guestId: known.id, tableId: "1", name: "dinner" });
  for (const [name, id] of Object.entries(ids)) expect(id, name).toEqual(expect.any(String));
});

const pathOf = (operation: Operation, changed: Record<string, string> = {}) =>
  operation.path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(changed[name] ?? ids[name] ?? "none"));

const queryOf = (operation: Operation, changed: Record<string, string> = {}) => {
  const asked = operation.parameters.filter((p) => p.in === "query" && p.required).map((p) => [p.name, String(sample(p.schema))]);
  return new URLSearchParams({ ...Object.fromEntries(asked), ...changed }).toString();
};

function send(operation: Operation, path: string, query: string, body = operation.body && sample(operation.body)) {
  const options: RequestOptions = { method: operation.method, body };
  return (operation.path.startsWith("/v1/public/") ? request : asStaff)(query ? `${path}?${query}` : path, options);
}

describe("a NUL in any text of a request", () => {
  it("reads the operations and their texts from the contract", () => {
    expect(operations.length).toBeGreaterThan(80);
    const merge = operations.find((o) => o.path.endsWith("/merge"));
    expect(withTextIn(merge!.body!, NUL)).toEqual([{ at: ".intoGuestId", value: { intoGuestId: NUL } }]);
  });

  it("names the fields of a staff body, gives a guest no details, and asks no one who they are", async () => {
    const body = { partySize: 0, zone: NUL, guest: { name: "Nuria", contact: NUL }, dietary: { note: NUL }, "nuria@example.com": NUL };
    const fields = ["zone", "guest.contact", "dietary", "?"].map((path) => ({ path, problem: "invalid" }));
    const staff = `/v1/venues/${ids.venueId}/reservations`;
    for (const reply of [await asStaff(staff, { body }), await request(staff, { body })]) {
      expect(reply).toMatchObject({ status: 400, body: { code: "invalid_request", details: { fields } } });
      expect(JSON.stringify(reply.body)).not.toMatch(/nuria/i);
    }
    const guest = await request(`/v1/public/${ids.bookingKey}/reservations`, { body });
    expect(guest.status).toBe(400);
    expect(guest.body).toEqual({ code: "invalid_request", message: "invalid_request", retryable: false });
  });

  it("names a query parameter the contract does not take, and not a free text", async () => {
    const staff = `/v1/venues/${ids.venueId}`;
    const guest = `/v1/public/${ids.bookingKey}/availability?date=${daysAhead(10)}`;
    const nul = encodeURIComponent(NUL);
    const answers = [
      [`${staff}/guests?other=${nul}`, [{ path: "other", problem: "unknown" }]],
      [`${staff}/guests?limit=${nul}`, [{ path: "limit", problem: "invalid" }]],
      [`${staff}/guests?name=${nul}`, undefined],
      [`${guest}&partySize=2&other=${nul}`, [{ path: "other", problem: "unknown" }]],
      [`${guest}&partySize=${nul}`, [{ path: "partySize", problem: "invalid" }]],
      [`${guest}&partySize=2&zone=${nul}`, undefined],
    ] as const;
    for (const [path, fields] of answers) {
      const { status, body } = await asStaff(path);
      expect({ status, code: body.code, fields: body.details?.fields }, path).toEqual({ status: 400, code: "invalid_request", fields });
    }
    // The query comes before the body.
    const both = await asStaff(`${staff}/reservations?other=1`, { body: { zone: NUL } });
    expect(both.body.details.fields).toEqual([{ path: "other", problem: "unknown" }]);
  });

  it.each(operations.map((o) => [`${o.method} ${o.path}`, o] as const))("%s refuses it", async (_name, operation) => {
    const answers: Record<string, unknown> = {};
    const refused: Record<string, unknown> = {};
    const ask = async (where: string, sent: ReturnType<typeof send>) => {
      const { status, body } = await sent;
      answers[where] = `${status} ${body.code}`;
      refused[where] = "400 invalid_request";
    };

    const queries = operation.parameters.filter((p) => p.in === "query").map((p) => p.name);
    for (const name of [...queries, "notInTheContract"]) {
      await ask(`?${name}`, send(operation, pathOf(operation), queryOf(operation, { [name]: NUL })));
    }
    for (const { at, value } of operation.body ? withTextIn(operation.body, NUL) : []) {
      await ask(at, send(operation, pathOf(operation), queryOf(operation), value));
    }
    // The body of the logo routes is an image, not text.
    if (operation.method !== "GET" && !operation.path.endsWith("/logo")) {
      await ask(".notInTheContract", send(operation, pathOf(operation), queryOf(operation), { notInTheContract: [{ deep: NUL }] }));
      await ask("a name", send(operation, pathOf(operation), queryOf(operation), { [NUL]: 1 }));
    }
    expect(answers).toEqual(refused);

    // An id with one names nothing, so it is not found rather than malformed.
    for (const [, name] of operation.path.matchAll(/\{(\w+)\}/g)) {
      const { status } = await send(operation, pathOf(operation, { [name!]: NUL }), queryOf(operation));
      expect(status, `{${name}}`).toBe(404);
    }
  });
});
