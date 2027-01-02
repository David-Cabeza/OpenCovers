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

async function seedItem(venue: Venue) {
  const res = await venue.asAdmin("/floor-items", { method: "POST", body: valid });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.item.id as string;
}

async function rejectJson(venue: Venue, route: string, method: string, body: unknown) {
  const before = await floorItems(venue);
  const res = await venue.asAdmin(route, { method, body });
  expect(res.status, JSON.stringify(res.body)).toBe(400);
  expect(res.body.code).toBe("invalid_request");
  expect(await floorItems(venue)).toEqual(before);
}

async function rejectRaw(venue: Venue, route: string, method: string, body: string | undefined) {
  const before = await floorItems(venue);
  const key = await venue.adminKey();
  const res = await fetch(serverUrl() + `/v1/venues/${venue.id}${route}`, {
    method,
    redirect: "error",
    headers: { apikey: key, "Content-Type": "application/json" },
    body,
  });
  const text = await res.text();
  expect(res.status, text).toBe(400);
  expect((JSON.parse(text) as { code: string }).code).toBe("invalid_request");
  expect(await floorItems(venue)).toEqual(before);
}

async function services(venue: Venue) {
  const res = await venue.asAdmin("/services");
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return byId(res.body.services);
}

describe("POST /floor-items rejects a bad body and writes nothing", () => {
  it("a malformed JSON body", needsAdminKey, async () => {
    const venue = await makeVenue();
    await seedItem(venue);
    await rejectRaw(venue, "/floor-items", "POST", "{not json");
  });

  it("an empty body", needsAdminKey, async () => {
    const venue = await makeVenue();
    await seedItem(venue);
    await rejectRaw(venue, "/floor-items", "POST", "");
  });

  it("no body", needsAdminKey, async () => {
    const venue = await makeVenue();
    await seedItem(venue);
    await rejectRaw(venue, "/floor-items", "POST", undefined);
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
  ])("%s", async (_name, body) => {
    const venue = await makeVenue();
    await seedItem(venue);
    await rejectJson(venue, "/floor-items", "POST", body);
  });
});

describe("PATCH /floor-items/{itemId} rejects a bad body and writes nothing", () => {
  it("a malformed JSON body", needsAdminKey, async () => {
    const venue = await makeVenue();
    const id = await seedItem(venue);
    await rejectRaw(venue, `/floor-items/${id}`, "PATCH", "{not json");
  });

  it("an empty body", needsAdminKey, async () => {
    const venue = await makeVenue();
    const id = await seedItem(venue);
    await rejectRaw(venue, `/floor-items/${id}`, "PATCH", "");
  });

  it("no body", needsAdminKey, async () => {
    const venue = await makeVenue();
    const id = await seedItem(venue);
    await rejectRaw(venue, `/floor-items/${id}`, "PATCH", undefined);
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
  ])("%s", async (_name, body) => {
    const venue = await makeVenue();
    const id = await seedItem(venue);
    await rejectJson(venue, `/floor-items/${id}`, "PATCH", body);
  });
});

describe("POST /services bounds the name", () => {
  it("refuses a name over 200 characters and stores nothing", async () => {
    const venue = await makeVenue();
    const before = await services(venue);
    const res = await venue.asAdmin("/services", {
      method: "POST",
      body: { name: "n".repeat(201), openStart: "12:00", openEnd: "16:00" },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.code).toBe("invalid_request");
    expect(await services(venue)).toEqual(before);
  });
});
