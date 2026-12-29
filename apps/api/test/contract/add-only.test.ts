// C79: a table or a service sent with `createOnly` is added, never written over one the venue already has.
import { describe, expect, it } from "vitest";
import { newVenue, type Venue } from "./kit";

const SERVICE = { name: "dinner", openStart: "20:00", openEnd: "23:00", minPartySize: 2, maxPartySize: 6, days: [4, 5, 6] };
const TABLE = { id: "t1", name: "Mesa 1", seats: 4, zone: "Terraza", shape: "square" };

const add = (venue: Venue, route: "/services" | "/tables", body: Record<string, unknown>) =>
  venue.asAdmin(route, { method: "POST", body: { ...body, createOnly: true } });

const listed = async (venue: Venue, route: "/services" | "/tables") =>
  (await venue.asAdmin(route)).body[route.slice(1)] as Record<string, unknown>[];

async function seeded() {
  const venue = await newVenue({ services: [SERVICE], tables: [TABLE] });
  // A place on the plan, so the case also sees that no layout field moves.
  expect((await venue.asAdmin("/tables/t1", { method: "PATCH", body: { x: 120, y: 80, rotation: 90 } })).status).toBe(200);
  return venue;
}

const CASES = [
  {
    route: "/services",
    taken: { name: "dinner", openStart: "12:00", openEnd: "16:00", days: [1] },
    fresh: (n: number) => ({ name: "lunch", openStart: `1${n}:00`, openEnd: "23:00" }),
    written: (n: number) => ({ name: "lunch", openStart: `1${n}:00` }),
  },
  {
    route: "/tables",
    taken: { id: "t1", name: "Otra", seats: 2 },
    fresh: (n: number) => ({ id: "t9", name: `Nueva ${n}`, seats: n + 2 }),
    written: (n: number) => ({ id: "t9", name: `Nueva ${n}`, seats: n + 2 }),
  },
] as const;

describe.each(CASES)("adding to $route with createOnly", ({ route, taken, fresh, written }) => {
  it("refuses a name or id the venue already has, and changes no field of the stored one", async () => {
    const venue = await seeded();
    const before = await listed(venue, route);

    const res = await add(venue, route, taken);

    expect({ status: res.status, code: res.body.code }).toEqual({ status: 409, code: "already_exists" });
    expect(await listed(venue, route)).toEqual(before);
  });

  it("lets one of several adds of the same one sent at once in, and refuses the others", async () => {
    const venue = await seeded();
    const sent = [0, 1, 2, 3, 4, 5, 6, 7];

    const answers = await Promise.all(sent.map((n) => add(venue, route, fresh(n))));

    const winners = sent.filter((n) => answers[n]!.status === 200);
    expect(winners).toHaveLength(1);
    expect(answers.filter((a) => a.status === 409 && a.body.code === "already_exists")).toHaveLength(sent.length - 1);
    const stored = await listed(venue, route);
    expect(stored).toHaveLength(2);
    expect(stored).toContainEqual(expect.objectContaining(written(winners[0]!)));
  });

  it("adds once when the same request is sent again, and the repeat changes nothing", async () => {
    const venue = await seeded();

    expect((await add(venue, route, fresh(0))).status).toBe(200);
    const added = await listed(venue, route);
    const again = await add(venue, route, fresh(0));

    expect({ status: again.status, code: again.body.code }).toEqual({ status: 409, code: "already_exists" });
    expect(added).toHaveLength(2);
    expect(await listed(venue, route)).toEqual(added);
  });

  it("still replaces the stored one when createOnly is left out or false", async () => {
    const venue = await seeded();

    for (const createOnly of [{}, { createOnly: false }]) {
      const res = await venue.asAdmin(route, { method: "POST", body: { ...taken, ...createOnly } });
      expect(res.status).toBe(200);
    }
    const stored = await listed(venue, route);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject(taken);
  });

  it("refuses a createOnly that is not a boolean, and writes nothing", async () => {
    const venue = await seeded();
    const before = await listed(venue, route);

    for (const createOnly of ["true", 1, null]) {
      const res = await venue.asAdmin(route, { method: "POST", body: { ...fresh(0), createOnly } });
      expect({ status: res.status, code: res.body.code }).toEqual({ status: 400, code: "invalid_request" });
    }
    expect(await listed(venue, route)).toEqual(before);
  });
});
