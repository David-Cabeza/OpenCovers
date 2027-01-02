import { describe, expect, it } from "vitest";
import { needsAdminKey, newVenue, serverUrl, type Venue } from "./kit";

const valid = { id: "t9", name: "T9", seats: 4 };

type Table = { id: string; [key: string]: unknown };

const seedVenue = () =>
  newVenue({
    services: [],
    tables: [{ id: "t1", name: "T1", seats: 2 }],
  });

async function tableList(venue: Venue): Promise<Table[]> {
  const res = await venue.asAdmin<{ tables: Table[] }>("/tables");
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return [...res.body.tables].sort((a, b) => a.id.localeCompare(b.id));
}

function expectRejected(reply: { status: number; body: { code: string } }) {
  expect(reply.status).toBe(400);
  expect(reply.body.code).toBe("invalid_request");
}

async function rejected(venue: Venue, method: "POST" | "PATCH", route: string, body: unknown) {
  const before = await tableList(venue);
  expectRejected(await venue.asAdmin(route, { method, body }));
  expect(await tableList(venue)).toEqual(before);
}

async function rawRejected(venue: Venue, method: "POST" | "PATCH", route: string, body?: string) {
  const before = await tableList(venue);
  const res = await fetch(`${serverUrl()}/v1/venues/${venue.id}${route}`, {
    method,
    redirect: "error",
    headers: { apikey: await venue.adminKey(), "Content-Type": "application/json" },
    body,
  });
  expectRejected({ status: res.status, body: await res.json() });
  expect(await tableList(venue)).toEqual(before);
}

describe("POST /tables rejects a bad body and writes nothing", () => {
  const cases: [string, unknown][] = [
    ["a null body", null],
    ["seats over the int range", { ...valid, seats: 99999999999 }],
    ["seats over the maximum of 200", { ...valid, seats: 201 }],
    ["seats in exponent form beyond the maximum", { ...valid, seats: 1e12 }],
    ["an empty name", { ...valid, name: "" }],
    ["a blank name", { ...valid, name: "   " }],
    ["a name over 80 characters", { ...valid, name: "n".repeat(81) }],
    ["a shape outside the list", { ...valid, shape: "hexagon" }],
    ["a non-string shape", { ...valid, shape: 3 }],
    ["a null shape", { ...valid, shape: null }],
    ["a non-string zone", { ...valid, zone: 5 }],
    ["a null zone", { ...valid, zone: null }],
    ["a zone over 80 characters", { ...valid, zone: "z".repeat(81) }],
    ["an id with a space", { ...valid, id: "mesa 1" }],
    ["an id of 5000 characters", { ...valid, id: "x".repeat(5000) }],
    ["an id of 65 characters", { ...valid, id: "x".repeat(65) }],
    ["an id that is a dot path segment", { ...valid, id: ".." }],
    ["an id with a slash", { ...valid, id: "a/b" }],
    ["an unknown field", { ...valid, posX: 40 }],
    ["an array body", [valid]],
    ["a number body", 5],
    ["a string body", "x"],
    ["a missing id", { name: "T9", seats: 4 }],
    ["an empty id", { ...valid, id: "" }],
    ["a numeric id", { ...valid, id: 5 }],
    ["a missing name", { id: "t9", seats: 4 }],
    ["a numeric name", { ...valid, name: 3 }],
    ["missing seats", { id: "t9", name: "T9" }],
    ["seats of 0", { ...valid, seats: 0 }],
    ["negative seats", { ...valid, seats: -1 }],
    ["fractional seats", { ...valid, seats: 2.5 }],
    ["string seats", { ...valid, seats: "4" }],
    ["null seats", { ...valid, seats: null }],
    ["an empty shape", { ...valid, shape: "" }],
  ];

  it.each(cases)("%s", async (_name, body) => {
    const venue = await seedVenue();
    await rejected(venue, "POST", "/tables", body);
  });

  it("a malformed JSON body", needsAdminKey, async () => {
    const venue = await seedVenue();
    await rawRejected(venue, "POST", "/tables", "{not json");
  });

  it("an empty body", needsAdminKey, async () => {
    const venue = await seedVenue();
    await rawRejected(venue, "POST", "/tables", "");
  });

  it("no body", needsAdminKey, async () => {
    const venue = await seedVenue();
    await rawRejected(venue, "POST", "/tables");
  });
});

describe("PATCH /tables/{tableId} rejects a bad body and writes nothing", () => {
  const cases: [string, unknown][] = [
    ["a null body", null],
    ["an array body", [{ x: 8 }]],
    ["an empty object", {}],
    ["a fractional x", { x: 1.5 }],
    ["an x over the int range", { x: 1e12 }],
    ["an x over 10000", { x: 10001 }],
    ["a negative y", { y: -8 }],
    ["a rotation of 360", { rotation: 360 }],
    ["a string x", { x: "40" }],
    ["a null rotation", { rotation: null }],
    ["a name, which only POST sets", { name: "Renamed" }],
    ["seats, which only POST sets", { seats: 6 }],
    ["a body id", { id: "t2", x: 8 }],
    ["a number body", 5],
    ["a string body", "x"],
    ["a null x", { x: null }],
    ["an x over the int range", { x: 99999999999 }],
    ["a fractional y", { y: 0.1 }],
    ["a y over 10000", { y: 10001 }],
    ["a fractional rotation", { rotation: 90.5 }],
    ["a boolean rotation", { rotation: true }],
    ["a bad field next to a good one", { x: 40, y: "no" }],
  ];

  it.each(cases)("%s", async (_name, body) => {
    const venue = await seedVenue();
    await rejected(venue, "PATCH", "/tables/t1", body);
  });

  it("a malformed JSON body", needsAdminKey, async () => {
    const venue = await seedVenue();
    await rawRejected(venue, "PATCH", "/tables/t1", "{not json");
  });

  it("an empty body", needsAdminKey, async () => {
    const venue = await seedVenue();
    await rawRejected(venue, "PATCH", "/tables/t1", "");
  });

  it("no body", needsAdminKey, async () => {
    const venue = await seedVenue();
    await rawRejected(venue, "PATCH", "/tables/t1");
  });

  it("an x of 1e999, which parses to Infinity", needsAdminKey, async () => {
    const venue = await seedVenue();
    await rawRejected(venue, "PATCH", "/tables/t1", '{"x":1e999}');
  });
});

describe("PATCH /tables/{tableId} refuses layout outside the floor editor's range", () => {
  it.each([{ x: -1 }, { y: -1 }, { x: -10000 }, { rotation: -1 }, { rotation: -90 }, { rotation: 360 }, { rotation: 450 }])(
    "refuses %j and writes nothing",
    async (layout) => {
      const venue = await seedVenue();
      await rejected(venue, "PATCH", "/tables/t1", layout);
    },
  );
});
