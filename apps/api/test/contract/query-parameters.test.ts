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
  if (schema.enum) return ["zzz", "", schema.enum[0].toUpperCase(), schema.enum.join(","), `${schema.enum[0]} `, ` ${schema.enum[0]}`];
  if (schema.type === "integer") {
    return ["zzz", "2zzz", "1.5", "-1", "", "02", "2 ", String(schema.minimum - 1), ...(schema.maximum ? [String(schema.maximum + 1)] : [])];
  }
  if (schema.format === "date") return ["zzz", "2030-02-30", "", `${date} `];
  if (schema.pattern) return ["zzz", "25:61", ""];
  return schema.minLength > 0 ? [""] : [];
}

function expectRefused(reply: Reply, fields: { path: string; problem: string; allowed?: string[] }[]) {
  expect(reply).toMatchObject({ status: 400, body: { code: "invalid_request", retryable: false } });
  expect(reply.body.details).toEqual({ fields });
  for (const { path } of fields) expect(reply.body.message).toContain(path);
}

const said = ({ status, body }: Reply) => ({ status, body });

/** What lets another website read an answer, and what forbids to keep it. */
const policy = ({ headers }: Reply) => ({
  readableFrom: headers.allowOrigin,
  neverStored: headers.cacheControl === "no-store",
});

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
        for (const twice of repeats ? [[good(parameter), "zzz"], ["zzz", good(parameter)]] : [[good(parameter), good(parameter)]]) {
          expectRefused(await send(operation, [...others, ...twice.map((value): [string, string] => [name, value])]), refusal("invalid"));
        }
        if (parameter.required) expectRefused(await send(operation, others), refusal("missing"));
      }
    },
  );

  it.each(operations.filter(({ isPage, method }) => !isPage && method === "GET").map((o) => [o.path, o] as const))(
    "GET %s refuses with the headers of its other answers",
    async (_path, operation) => {
      const required = operation.query.filter((p) => p.required).map((p): [string, string] => [p.name, good(p)]);
      const refused = await send(operation, [...required, ["x", "1"]]);
      expect(refused.status).toBe(400);
      expect(policy(refused)).toEqual(policy(await send(operation, required)));
    },
  );

  // What a mail client or an advert adds to a link must never stop a person.
  it.each(operations.filter(({ isPage }) => isPage).map((o) => [`${o.method} ${o.path}`, o] as const))(
    "%s answers as if the link carried nothing of another's",
    async (_name, operation) => {
      const added: Query = [["utm_source", "newsletter"], ["fbclid", "x1"], ["gclid", "x2"], ["lang", "zzz"]];
      expect(said(await send(operation, added))).toEqual(said(await send(operation, [])));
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
      expect(said(await request(path))).toEqual(said(admin));
      expect((await request(path, { method: "HEAD" })).status).toBe(400);
    }
  });

  it("names a parameter that carries a NUL", async () => {
    expectRefused(await staff(`/agenda?date=${date}%00`), [{ path: "date", problem: "invalid" }]);
    expectRefused(await staff("/agenda?x=%00"), [{ path: "x", problem: "unknown" }]);
  });

  it("names 20 parameters at most, however many were sent", async () => {
    const names = Array.from({ length: 1_000 }, (_, i) => `x${i}`);
    const refused = async (count: number) => {
      const reply = await staff(`/agenda?${names.slice(0, count).join("&")}`);
      expectRefused(reply, names.slice(0, Math.min(count, 20)).map((path) => ({ path, problem: "unknown" })));
      return reply.body.message;
    };
    expect(await refused(20)).toMatch(/: x19$/);
    for (const count of [21, 700]) expect(await refused(count)).toMatch(/: x19\. There are more, not named here$/);
  });

  it("names nothing of a query that is too long or is not UTF-8", async () => {
    const long = (length: number) => `?name=${"a".repeat(length - "?name=".length)}`;
    expect((await staff(`/guests${long(4096)}`)).status).toBe(200);
    for (const query of [long(4097), "?name=%FF", "?%C3=1", "?x=1&name=%ED%A0%80"]) {
      expect(said(await staff(`/guests${query}`)), query.slice(0, 30)).toEqual({
        status: 400,
        body: { code: "invalid_request", message: "The query must be UTF-8 text of at most 4096 characters", retryable: false },
      });
    }
    expect((await staff("/guests?name=50%")).status).toBe(200);
    expect((await staff("/guests?name=%C3%B1")).status).toBe(200);
  });

  it("of a public profile can be read from any website, and of a new link is not to be stored", async () => {
    expect(policy(await staff("/public.jsonld?x=1")).readableFrom).toBe("*");
    const reply = await staff("/reservations/none/self-service-link?x=1", { method: "POST" });
    expect(reply.status).toBe(400);
    expect(policy(reply).neverStored).toBe(true);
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
      [`/reservations/search?dateStart=${date}`, absent("dateEnd")],
      [`/reservations/search?dateEnd=${day}`, absent("dateStart")],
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
