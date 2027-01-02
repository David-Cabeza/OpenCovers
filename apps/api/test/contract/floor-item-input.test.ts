import { describe, expect, it } from "vitest";
import { needsAdminKey, newVenue, serverUrl, type Venue } from "./kit";

const valid = { type: "bar", label: "Barra", width: 200, height: 44 };

const makeVenue = () =>
  newVenue({
    services: [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }],
    tables: [],
  });

const byId = <T extends { id: string }>(rows: T[]) =>
  [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

async function floorItems(venue: Venue) {
  const res = await venue.asAdmin("/floor-items");
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return byId(res.body.items);
}

async function addItem(venue: Venue, item: Record<string, unknown>) {
  const res = await venue.asAdmin("/floor-items", { method: "POST", body: item });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  expect(res.body.item).toMatchObject(item);
  return res.body.item.id as string;
}

// Each item sits at a position of its own: a refused write that stores 0 or a default shows.
async function seedVenues() {
  const venue = await makeVenue();
  const id = await addItem(venue, { ...valid, posX: 16, posY: 24 });
  const other = await makeVenue();
  const plant = await addItem(other, { type: "plant", label: "", posX: 8, posY: 8, width: 28, height: 28 });
  const turned = await other.asAdmin(`/floor-items/${plant}`, { method: "PATCH", body: { rotation: 90 } });
  expect(turned.status, JSON.stringify(turned.body)).toBe(200);
  expect(turned.body.items).toMatchObject([{ id: plant, rotation: 90 }]);
  return { venue, other, id };
}

type Venues = Awaited<ReturnType<typeof seedVenues>>;

const everyItem = async ({ venue, other }: Venues) => [await floorItems(venue), await floorItems(other)];

// The venue's admin key and no Idempotency-Key, which the staff app does not send: the kit's own requests always carry one.
async function rejectRaw(venues: Venues, route: string, method: string, body: string | undefined) {
  const before = await everyItem(venues);
  const key = await venues.venue.adminKey();
  const res = await fetch(serverUrl() + `/v1/venues/${venues.venue.id}${route}`, {
    method,
    redirect: "error",
    headers: { apikey: key, "Content-Type": "application/json" },
    body,
  });
  const text = await res.text();
  expect(res.status, text).toBe(400);
  expect((JSON.parse(text) as { code: string }).code).toBe("invalid_request");
  expect(await everyItem(venues)).toEqual(before);
}

const rejectJson = (venues: Venues, route: string, method: string, body: unknown) =>
  rejectRaw(venues, route, method, JSON.stringify(body));

async function services(venue: Venue) {
  const res = await venue.asAdmin("/services");
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return byId(res.body.services);
}

describe("POST /floor-items rejects a bad body and writes nothing", () => {
  it("a malformed JSON body", needsAdminKey, async () => {
    await rejectRaw(await seedVenues(), "/floor-items", "POST", "{not json");
  });

  it("an empty body", needsAdminKey, async () => {
    await rejectRaw(await seedVenues(), "/floor-items", "POST", "");
  });

  it("no body", needsAdminKey, async () => {
    await rejectRaw(await seedVenues(), "/floor-items", "POST", undefined);
  });

  it.each([
    ["a null body", null],
    ["an array body", [valid]],
    ["a number body", 5],
    ["an empty object", {}],
    ["a missing type", { label: "x" }],
    ["an empty type", { ...valid, type: "" }],
    ["a numeric type", { ...valid, type: 3 }],
    ["a null type", { ...valid, type: null }],
    ["a type over 32 characters", { ...valid, type: "t".repeat(33) }],
    ["a type with a space", { ...valid, type: "big bar" }],
    ["a type with upper case", { ...valid, type: "Bar" }],
    ["a non-string label", { ...valid, label: 5 }],
    ["a null label", { ...valid, label: null }],
    ["a label over 80 characters", { ...valid, label: "l".repeat(81) }],
    ["a string posX", { ...valid, posX: "9" }],
    ["a null posX", { ...valid, posX: null }],
    ["a fractional posX", { ...valid, posX: 1.5 }],
    ["a negative posY", { ...valid, posY: -1 }],
    ["posX over 10000", { ...valid, posX: 10001 }],
    ["posX in exponent form beyond the int range", { ...valid, posX: 1e12 }],
    ["width of 0", { ...valid, width: 0 }],
    ["width over 2000", { ...valid, width: 2001 }],
    ["a fractional height", { ...valid, height: 40.5 }],
    ["height over the int range", { ...valid, height: 99999999999 }],
    ["a null width", { ...valid, width: null }],
    ["a body id", { ...valid, id: "mine" }],
    ["a rotation", { ...valid, rotation: 90 }],
    ["an unknown field", { ...valid, color: "red" }],
  ])("%s", needsAdminKey, async (_name, body) => {
    await rejectJson(await seedVenues(), "/floor-items", "POST", body);
  });
});

describe("PATCH /floor-items/{itemId} rejects a bad body and writes nothing", () => {
  it("a malformed JSON body", needsAdminKey, async () => {
    const venues = await seedVenues();
    await rejectRaw(venues, `/floor-items/${venues.id}`, "PATCH", "{not json");
  });

  it("an empty body", needsAdminKey, async () => {
    const venues = await seedVenues();
    await rejectRaw(venues, `/floor-items/${venues.id}`, "PATCH", "");
  });

  it("no body", needsAdminKey, async () => {
    const venues = await seedVenues();
    await rejectRaw(venues, `/floor-items/${venues.id}`, "PATCH", undefined);
  });

  it.each([
    ["a null body", null],
    ["an array body", []],
    ["an empty object", {}],
    ["a string x", { x: "5" }],
    ["a null x", { x: null }],
    ["a fractional x", { x: 1.5 }],
    ["a negative y", { y: -1 }],
    ["x over 10000", { x: 10001 }],
    ["x beyond the int range", { x: 1e12 }],
    ["rotation of 360", { rotation: 360 }],
    ["a negative rotation", { rotation: -90 }],
    ["a fractional rotation", { rotation: 90.5 }],
    ["width of 0", { width: 0 }],
    ["width over 2000", { width: 2001 }],
    ["a fractional height", { height: 2.5 }],
    ["a null height", { height: null }],
    ["a type", { type: "plant" }],
    ["a label", { x: 1, label: "otra" }],
    ["a body id", { x: 1, id: "other" }],
    ["a valid field next to an invalid one", { x: 5, y: "6" }],
  ])("%s", needsAdminKey, async (_name, body) => {
    const venues = await seedVenues();
    await rejectJson(venues, `/floor-items/${venues.id}`, "PATCH", body);
  });
});

describe("POST /services bounds the name", () => {
  it("refuses a name over 200 characters and stores nothing", needsAdminKey, async () => {
    const venues = await seedVenues();
    const everyService = async () => [await services(venues.venue), await services(venues.other)];
    const before = await everyService();
    const body = { name: "n".repeat(201), openStart: "12:00", openEnd: "16:00" };
    await rejectJson(venues, "/services", "POST", body);
    expect(await everyService()).toEqual(before);
  });
});
