// C155: a request says exactly what its address asks, or it is refused by name.
import { beforeAll, describe, expect, it } from "vitest";
import { daysAhead, newVenue, request, type Reply, type RequestOptions, type Venue } from "./kit";
import { operations, type Operation } from "./operations";

type Query = [name: string, value: string][];

const date = daysAhead(10);
let venue: Venue;
let bookingKey: string;

beforeAll(async () => {
  venue = await newVenue({
    services: [{ name: "dinner", openStart: "19:00", openEnd: "23:00" }],
    tables: [
      { id: "1", name: "T1", seats: 4, zone: "Sala" },
      { id: "2", name: "T2", seats: 4, zone: "Patio" },
    ],
  });
  const online = await venue.asAdmin("/online-booking", {
    method: "PUT",
    body: { enabled: true, privacyNoticeUrl: "https://casa.example/privacy", publicZones: ["Sala", "Patio"] },
  });
  expect(online.status, JSON.stringify(online.body)).toBe(200);
  bookingKey = online.body.bookingKey;
});

/** The operation as the venue's admin, or with no credentials where it is not one of a venue. */
function send({ method, path }: Operation, query: Query): Promise<Reply> {
  const ids: Record<string, string> = { venueId: venue.id, bookingKey };
  const at = path.replace(/\{(\w+)\}/g, (_, name: string) => ids[name] ?? "none") + (query.length > 0 ? `?${new URLSearchParams(query)}` : "");
  const options: RequestOptions = { method, ...(method === "GET" ? {} : { body: {} }) };
  const ofVenue = `/v1/venues/${venue.id}`;
  return at.startsWith(`${ofVenue}/`) ? venue.asAdmin(at.slice(ofVenue.length), options) : request(at, options);
}

type Parameter = Operation["query"][number];

const good = ({ name, schema }: Parameter): string => {
  if (schema.enum) return schema.enum[0];
  if (schema.type === "integer") return String(schema.minimum + 1);
  if (schema.format === "date") return date;
  if (schema.pattern) return schema.example;
  return name === "cursor" ? `${venue.id}:1` : "a";
};

/** Values the schema of a parameter does not take. A free text has none but the empty one, where the contract says so. */
function impossible({ schema }: Parameter): string[] {
  if (schema.enum) return ["zzz", "", schema.enum[0].toUpperCase(), schema.enum.join(",")];
  if (schema.type === "integer") {
    return ["zzz", "2zzz", "1.5", "-1", "", String(schema.minimum - 1), ...(schema.maximum ? [String(schema.maximum + 1)] : [])];
  }
  if (schema.format === "date") return ["zzz", "2030-02-30", ""];
  if (schema.pattern) return ["zzz", "25:61", ""];
  return schema.minLength > 0 ? [""] : [];
}

function expectRefused(reply: Reply, fields: { path: string; problem: string; allowed?: string[] }[]) {
  expect(reply).toMatchObject({ status: 400, body: { code: "invalid_request", retryable: false } });
  expect(reply.body.details).toEqual({ fields });
  for (const { path } of fields) expect(reply.body.message).toContain(path);
}

describe("every operation of the contract", () => {
  it("is read from it, with its parameters", () => {
    expect(operations.length).toBeGreaterThan(85);
    const search = operations.find(({ path }) => path.endsWith("/reservations/search"))!;
    expect(search.query.map(({ name }) => name)).toEqual(["dateStart", "dateEnd", "nightStart", "nightEnd", "status"]);
  });

  it("lists the refusal among its answers", () => {
    const silent = operations.filter(({ isPage, answers }) => !isPage && !answers.includes("400") && !answers.includes("default"));
    expect(silent.map(({ method, path }) => `${method} ${path}`)).toEqual([]);
  });

  it.each(operations.filter(({ isPage }) => !isPage).map((o) => [`${o.method} ${o.path}`, o] as const))(
    "%s refuses a parameter or a value it does not take, and names it",
    async (_name, operation) => {
      const required = operation.query.filter((p) => p.required).map((p): [string, string] => [p.name, good(p)]);
      expectRefused(await send(operation, [...required, ["notInTheContract", "x"]]), [{ path: "notInTheContract", problem: "unknown" }]);
      expectRefused(await send(operation, [...required, ["utm_source", "x"]]), [{ path: "utm_source", problem: "unknown" }]);

      for (const parameter of operation.query) {
        const { name, schema, repeats } = parameter;
        const others = required.filter(([other]) => other !== name);
        const refusal = (problem: string) => [{ path: name, problem, ...(schema.enum ? { allowed: schema.enum } : {}) }];
        for (const value of impossible(parameter)) {
          expectRefused(await send(operation, [...others, [name, value]]), refusal("invalid"));
        }
        const twice = await send(operation, [...others, [name, good(parameter)], [name, repeats ? "zzz" : good(parameter)]]);
        expectRefused(twice, refusal("invalid"));
        if (parameter.required) expectRefused(await send(operation, others), refusal("missing"));
      }
    },
  );

  // What a mail client or an advert adds to a link must never stop a person.
  it.each(operations.filter(({ isPage }) => isPage).map((o) => [`${o.method} ${o.path}`, o] as const))(
    "%s answers as if the link carried nothing of another's",
    async (_name, operation) => {
      const added: Query = [["utm_source", "newsletter"], ["fbclid", "x1"], ["gclid", "x2"], ["lang", "zzz"]];
      expect(await send(operation, added)).toEqual(await send(operation, []));
    },
  );
});

describe("the refusal", () => {
  const staff = (query: string, options?: RequestOptions) => venue.asAdmin(query, options);

  it("says the values of a closed list", async () => {
    const reply = await staff(`/reservations/search?nightStart=${date}&nightEnd=${daysAhead(11)}&status=zzz`);
    expect(reply.body).toEqual({
      code: "invalid_request",
      message: "Invalid query parameter: status, which takes booked, seated, attended, no_show, cancelled",
      retryable: false,
      details: { fields: [{ path: "status", problem: "invalid", allowed: ["booked", "seated", "attended", "no_show", "cancelled"] }] },
    });
  });

  it("repeats nothing personal, neither a value nor a name that is not one", async () => {
    for (const query of ["contact=nuria@example.com&contact=611222333", "nmae=Nuria", "nuria@example.com=1", "limit=Nuria", "nuria@example.com"]) {
      const reply = await staff(`/guests?${query}`);
      expect(reply.status, query).toBe(400);
      expect(JSON.stringify(reply.body), query).not.toMatch(/nuria|611222333/i);
    }
  });

  it("is the same for whoever asks, so it says nothing of the venue", async () => {
    const asked = `/agenda?night=${date}&x=1`;
    const admin = await staff(asked);
    expectRefused(admin, [{ path: "x", problem: "unknown" }]);
    for (const path of [`/v1/venues/${venue.id}${asked}`, `/v1/venues/none${asked}`]) {
      expect(await request(path)).toEqual(admin);
      expect((await request(path, { method: "HEAD" })).status).toBe(400);
    }
  });

  it("names a parameter that carries a NUL", async () => {
    expectRefused(await staff(`/agenda?date=${date}%00`), [{ path: "date", problem: "invalid" }]);
    expectRefused(await staff("/agenda?x=%00"), [{ path: "x", problem: "unknown" }]);
  });

  it("names 20 parameters at most, however many were sent", async () => {
    const names = Array.from({ length: 1_000 }, (_, i) => `x${i}`);
    expectRefused(await staff(`/agenda?${names.join("&")}`), names.slice(0, 20).map((path) => ({ path, problem: "unknown" })));
  });

  it("comes after the origin of a write with a session cookie", async () => {
    const reply = await staff("/reservations?x=1", { body: {}, headers: { Origin: "https://elsewhere.example" } });
    expect(reply).toMatchObject({ status: 403, body: { code: "forbidden" } });
  });

  it("comes before a write, which writes nothing and leaves its key free", async () => {
    const idempotencyKey = crypto.randomUUID();
    const body = { date, time: "20:00", partySize: 2 };
    expectRefused(await staff("/reservations?dryRun=true", { body, idempotencyKey }), [{ path: "dryRun", problem: "unknown" }]);
    expect((await staff(`/agenda?date=${date}`)).body.reservations).toEqual([]);
    expect((await staff("/reservations", { body, idempotencyKey })).status).toBe(200);
  });

  it("names the parameters that do not go together, and the one another needs", async () => {
    const day = daysAhead(11);
    const both = (...names: string[]) => names.map((path) => ({ path, problem: "invalid" }));
    const absent = (...names: string[]) => names.map((path) => ({ path, problem: "missing" }));
    const zone = `/availability?date=${date}&partySize=2&zone=Sala`;
    for (const [query, fields] of [
      ["/agenda", absent("night")],
      [`/agenda?date=${date}&night=${date}`, both("date", "night")],
      [`/floor?date=${date}&night=${date}`, both("date", "night")],
      ["/reservations/search", absent("dateStart", "dateEnd")],
      [`/reservations/search?nightEnd=${day}`, absent("nightStart")],
      [`/reservations/search?dateStart=${date}&nightEnd=${day}`, both("dateStart", "nightEnd")],
      [`/reservations/search?nightStart=${date}&nightEnd=${daysAhead(900)}`, both("nightEnd")],
      [zone, [...both("zone"), ...absent("reservationId")]],
    ] as const) {
      expectRefused(await staff(query), [...fields]);
    }
  });

  it("names a cursor that is not one of this venue", async () => {
    for (const route of ["events", "guests", "audit", "blocklist"]) {
      for (const cursor of ["zzz", "none:1", `${venue.id}:5abc`, `${venue.id}:`]) {
        expectRefused(await staff(`/${route}?cursor=${encodeURIComponent(cursor)}`), [{ path: "cursor", problem: "invalid" }]);
      }
    }
  });

  it("names what this venue does not take online", async () => {
    const times = (query: string) => request(`/v1/public/${bookingKey}/availability?date=${date}&${query}`);
    expectRefused(await times("partySize=2&zone=Tereza"), [{ path: "zone", problem: "invalid" }]);
    expectRefused(await times("partySize=9999"), [{ path: "partySize", problem: "invalid" }]);
    expect((await times("partySize=2&zone=Patio")).status).toBe(200);
  });
});
