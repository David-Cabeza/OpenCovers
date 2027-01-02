import { describe, expect, it } from "vitest";
import { needsAdminKey, newVenue, serverUrl, type Venue } from "./kit";

const valid = { id: "t9", name: "T9", seats: 4 };

type Table = { id: string; [key: string]: unknown };

// A venue's table at a position of its own: a refused write that stores 0 or a default shows.
async function venueWithTable(id: string, seats: number, layout: { x: number; y: number; rotation?: number }) {
  const venue = await newVenue({ services: [], tables: [{ id, name: id.toUpperCase(), seats }] });
  const res = await venue.asAdmin<{ tables: Table[] }>(`/tables/${id}`, { method: "PATCH", body: layout });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body.tables).toMatchObject([{ id, posX: layout.x, posY: layout.y, rotation: layout.rotation ?? 0 }]);
  return venue;
}

const seedVenues = async () => ({
  venue: await venueWithTable("t1", 2, { x: 16, y: 24 }),
  other: await venueWithTable("b1", 4, { x: 8, y: 8, rotation: 90 }),
});

type Venues = Awaited<ReturnType<typeof seedVenues>>;

async function tableList(venue: Venue): Promise<Table[]> {
  const res = await venue.asAdmin<{ tables: Table[] }>("/tables");
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return [...res.body.tables].sort((a, b) => a.id.localeCompare(b.id));
}

const everyTable = async ({ venue, other }: Venues) => [await tableList(venue), await tableList(other)];

// The venue's admin key and no Idempotency-Key: the kit's own requests always carry one.
async function rawRejected(venues: Venues, method: "POST" | "PATCH", route: string, body?: string) {
  const before = await everyTable(venues);
  const res = await fetch(`${serverUrl()}/v1/venues/${venues.venue.id}${route}`, {
    method,
    redirect: "error",
    headers: { apikey: await venues.venue.adminKey(), "Content-Type": "application/json" },
    body,
  });
  const text = await res.text();
  expect(res.status, text).toBe(400);
  expect((JSON.parse(text) as { code: string }).code).toBe("invalid_request");
  expect(await everyTable(venues)).toEqual(before);
}

const rejected = (venues: Venues, method: "POST" | "PATCH", route: string, body: unknown) =>
  rawRejected(venues, method, route, JSON.stringify(body));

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

  it.each(cases)("%s", needsAdminKey, async (_name, body) => {
    const venues = await seedVenues();
    await rejected(venues, "POST", "/tables", body);
  });

  it("a malformed JSON body", needsAdminKey, async () => {
    const venues = await seedVenues();
    await rawRejected(venues, "POST", "/tables", "{not json");
  });

  it("an empty body", needsAdminKey, async () => {
    const venues = await seedVenues();
    await rawRejected(venues, "POST", "/tables", "");
  });

  it("no body", needsAdminKey, async () => {
    const venues = await seedVenues();
    await rawRejected(venues, "POST", "/tables");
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

  it.each(cases)("%s", needsAdminKey, async (_name, body) => {
    const venues = await seedVenues();
    await rejected(venues, "PATCH", "/tables/t1", body);
  });

  it("a malformed JSON body", needsAdminKey, async () => {
    const venues = await seedVenues();
    await rawRejected(venues, "PATCH", "/tables/t1", "{not json");
  });

  it("an empty body", needsAdminKey, async () => {
    const venues = await seedVenues();
    await rawRejected(venues, "PATCH", "/tables/t1", "");
  });

  it("no body", needsAdminKey, async () => {
    const venues = await seedVenues();
    await rawRejected(venues, "PATCH", "/tables/t1");
  });

  it("an x of 1e999, which parses to Infinity", needsAdminKey, async () => {
    const venues = await seedVenues();
    await rawRejected(venues, "PATCH", "/tables/t1", '{"x":1e999}');
  });
});

describe("PATCH /tables/{tableId} refuses layout outside the floor editor's range", () => {
  it.each([{ x: -1 }, { y: -1 }, { x: -10000 }, { rotation: -1 }, { rotation: -90 }, { rotation: 360 }, { rotation: 450 }])(
    "refuses %j and writes nothing",
    needsAdminKey,
    async (layout) => {
      const venues = await seedVenues();
      await rejected(venues, "PATCH", "/tables/t1", layout);
    },
  );
});
