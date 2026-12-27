import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ApiError, apiPath, request } from "../src/client.js";
import { fail, NEXT } from "../src/fail.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const CONTRACT_TOOLS = [
  "reservation.availability",
  "reservation.availability_explain",
  "reservation.agenda",
  "reservation.list",
  "reservation.search",
  "reservation.get",
  "reservation.create",
  "reservation.walk_in",
  "reservation.modify",
  "reservation.cancel",
  "reservation.status",
  "reservation.events",
  "reservation.erasure",
  "waitlist.list",
  "waitlist.add",
  "waitlist.seat",
  "waitlist.cancel",
  "venue.getConfig",
  "venue.setConfig",
  "venue.list",
  "venue.floor",
];

// What the API answers on GET /floor: guest name and layout included. The MCP tool keeps only what C107 lists.
const FLOOR = {
  tables: [
    { id: "t1", name: "Mesa 1", seats: 2, zone: "Sala", shape: "round", posX: 10, posY: 20, rotation: 0, occupied: true, reservationId: "r1", partySize: 2, guestName: "Ana Ruiz", overdueMinutes: 25 },
    { id: "t2", name: "Mesa 2", seats: 4, zone: "Terraza", shape: "square", posX: 30, posY: 40, rotation: 90, occupied: false },
  ],
};
const EXPLANATION = {
  date: "2026-11-12",
  time: "17:00",
  partySize: 2,
  available: false,
  reasons: [{ code: "outside_hours", message: "m", details: { rule: "hours", services: [] } }],
  nearest: ["16:00", "19:00"],
};
const VENUES = { venues: [{ id: "v-1", name: "La Taberna del Faro", timezone: "Europe/Madrid", enabled: true, role: "read" }] };

const KEYED_WRITES: [string, Record<string, unknown>][] = [
  ["reservation.create", { venueId: "v", date: "2026-11-12", time: "21:00", partySize: 2 }],
  ["reservation.walk_in", { venueId: "v", partySize: 2 }],
  ["reservation.modify", { venueId: "v", id: "r", partySize: 3, version: 1 }],
  ["reservation.cancel", { venueId: "v", id: "r" }],
  ["reservation.status", { venueId: "v", id: "r", status: "seated" }],
  ["waitlist.add", { venueId: "v", partySize: 2 }],
  ["waitlist.seat", { venueId: "v", id: "w" }],
  ["waitlist.cancel", { venueId: "v", id: "w" }],
];

// One accepted call of every tool. A tool added without a row here fails "covers every tool the server lists".
const GOOD_CALLS: Record<string, Record<string, unknown>> = {
  "venue.list": {},
  "venue.floor": { venueId: "v" },
  "reservation.availability": { venueId: "v", date: "2026-11-12", partySize: 2 },
  "reservation.availability_explain": { venueId: "v", date: "2026-11-12", time: "17:00", partySize: 2 },
  "reservation.agenda": { venueId: "v" },
  "reservation.list": { venueId: "v" },
  "reservation.search": { venueId: "v" },
  "reservation.get": { venueId: "v", id: "r" },
  "reservation.create": { venueId: "v", date: "2026-11-12", time: "21:00", partySize: 2 },
  "reservation.walk_in": { venueId: "v", partySize: 2 },
  "reservation.modify": { venueId: "v", id: "r", partySize: 3, version: 1 },
  "reservation.cancel": { venueId: "v", id: "r" },
  "reservation.status": { venueId: "v", id: "r", status: "seated" },
  "reservation.events": { venueId: "v" },
  "reservation.erasure": { venueId: "v", guestId: "g" },
  "venue.getConfig": { venueId: "v" },
  "venue.setConfig": { venueId: "v", slotIntervalMinutes: 30 },
  "waitlist.list": { venueId: "v" },
  "waitlist.add": { venueId: "v", partySize: 2 },
  "waitlist.seat": { venueId: "v", id: "w" },
  "waitlist.cancel": { venueId: "v", id: "w" },
};

const pkgDir = path.resolve(import.meta.dirname, "..");

let client: Client;
let api: Server;
const sent: { path: string; key: string | undefined }[] = [];
const bodies: Record<string, unknown>[] = [];
// Set by a test to answer every call with a failure, or with nothing at all.
let failure: { status: number; body: string; headers?: Record<string, string> } | "lost" | undefined;

beforeAll(async () => {
  api = createHttpServer((req, res) => {
    const key = req.headers["idempotency-key"];
    sent.push({ path: req.url ?? "", key: typeof key === "string" ? key : undefined });
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      bodies.push(raw ? JSON.parse(raw) : {});
      const url = req.url ?? "";
      if (failure === "lost") return void req.socket.destroy();
      if (failure) return void res.writeHead(failure.status, failure.headers).end(failure.body);
      if (url.includes("/reservations/late-bad/")) {
        res.writeHead(400, { "content-type": "application/json" }).end(
          JSON.stringify({
            code: "invalid_request",
            message: "invalid",
            retryable: false,
            details: { fields: [{ path: "lateMinutes", problem: "invalid" }, { path: "rating", problem: "out_of_range" }, { path: "guest.contact secret@example.com", problem: "x" }] },
          }),
        );
        return;
      }
      const reply = url === "/v1/venues" ? VENUES : url.startsWith("/v1/venues/v/floor") ? FLOOR : url.startsWith("/v1/venues/v/availability/explain") ? EXPLANATION : {};
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  const { port } = api.address() as AddressInfo;
  const transport = new StdioClientTransport({
    command: "node_modules/.bin/tsx",
    args: ["src/index.ts"],
    cwd: pkgDir,
    env: { ...process.env, OPENCOVERS_API_KEY: "test-key", OPENCOVERS_BASE_URL: `http://127.0.0.1:${port}` },
    stderr: "pipe",
  });
  client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(transport);
});

afterAll(async () => {
  await client.close();
  api.close();
});

describe("opencovers MCP server", () => {
  it("exposes every tool in the contract", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([...CONTRACT_TOOLS].sort());
  });

  it("sets all three hints explicitly on every tool", async () => {
    const { tools } = await client.listTools();
    for (const tool of tools) {
      for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint"] as const) {
        expect(typeof tool.annotations?.[hint], `${tool.name} ${hint}`).toBe("boolean");
      }
    }
  });

  it("marks every read tool read-only and every other tool as a write", async () => {
    const { tools } = await client.listTools();
    const reads = [
      "reservation.availability",
      "reservation.availability_explain",
      "reservation.agenda",
      "reservation.list",
      "reservation.search",
      "reservation.get",
      "reservation.events",
      "waitlist.list",
      "venue.getConfig",
      "venue.list",
      "venue.floor",
    ];
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(reads.includes(tool.name));
    }
  });

  it("marks only what removes or overwrites as destructive", async () => {
    const { tools } = await client.listTools();
    const destructive = tools.filter((t) => t.annotations?.destructiveHint).map((t) => t.name).sort();
    expect(destructive).toEqual([
      "reservation.cancel",
      "reservation.erasure",
      "reservation.modify",
      "venue.setConfig",
      "waitlist.cancel",
    ]);
  });

  // The hint is the tool's and not one call's: a client may repeat on its own a call that left the key or version out.
  it("says idempotentHint only for a read, or a write that cannot be sent without its key and its version", async () => {
    const { tools } = await client.listTools();
    for (const { name, annotations, inputSchema } of tools) {
      const { properties, required = [] } = inputSchema as { properties: Record<string, unknown>; required?: string[] };
      if (annotations?.readOnlyHint) expect(annotations.idempotentHint, name).toBe(true);
      else if (!required.includes("idempotencyKey") || ("version" in properties && !required.includes("version"))) {
        expect(annotations?.idempotentHint, name).toBe(false);
      }
    }
  });

  it("offers an idempotencyKey on every keyed write and tells the caller to resend it on retry", async () => {
    const { tools } = await client.listTools();
    const keyed = tools
      .filter((t) => (t.inputSchema as { properties: Record<string, unknown> }).properties.idempotencyKey)
      .map((t) => t.name)
      .sort();
    expect(keyed).toEqual([...KEYED_WRITES.map(([name]) => name)].sort());
    for (const name of keyed) {
      const tool = tools.find((t) => t.name === name);
      expect(tool?.description, name).toContain("Pass the same idempotencyKey when you retry");
      expect(tool?.inputSchema.required ?? [], name).not.toContain("idempotencyKey");
    }
  });

  it("accepts the closed consent set on create, walk-in and modify", async () => {
    const { tools } = await client.listTools();
    for (const name of ["reservation.create", "reservation.walk_in", "reservation.modify"]) {
      const schema = tools.find((t) => t.name === name)?.inputSchema as {
        properties: Record<string, { enum?: string[] }>;
      };
      expect(schema.properties.consent.enum).toEqual(["unknown", "granted", "denied"]);
    }
  });

  it("sets the overbooking ceiling from 0 to 1000 in venue.setConfig", async () => {
    const { tools } = await client.listTools();
    const schema = tools.find((t) => t.name === "venue.setConfig")?.inputSchema as {
      properties: Record<string, { minimum?: number; maximum?: number }>;
    };
    expect(schema.properties.overbookingCeiling).toMatchObject({ minimum: 0, maximum: 1000 });
  });

  it("sets the slot interval from 5 to 240 in venue.setConfig", async () => {
    const { tools } = await client.listTools();
    const schema = tools.find((t) => t.name === "venue.setConfig")?.inputSchema as {
      properties: Record<string, { minimum?: number; maximum?: number }>;
    };
    expect(schema.properties.slotIntervalMinutes).toMatchObject({ minimum: 5, maximum: 240 });
  });

  it("sets the booking policy in venue.setConfig", async () => {
    const { tools } = await client.listTools();
    const schema = tools.find((t) => t.name === "venue.setConfig")?.inputSchema as {
      properties: Record<string, unknown>;
    };
    const shape = (name: string) => JSON.stringify(schema.properties[name]);
    expect(shape("maxAdvanceDays")).toContain('"maximum":1000');
    expect(shape("maxActivePerGuestPerDay")).toContain('"maximum":100');
    expect(shape("blockedDates")).toContain('"maxItems":366');
  });

  it("accepts the closed reconfirmation set on create and modify but not on walk-in", async () => {
    const { tools } = await client.listTools();
    for (const name of ["reservation.create", "reservation.modify"]) {
      const schema = tools.find((t) => t.name === name)?.inputSchema as {
        properties: Record<string, { enum?: string[] }>;
      };
      expect(schema.properties.reconfirmation.enum).toEqual(["none", "requested", "confirmed", "declined", "no_answer"]);
    }
    const walkIn = tools.find((t) => t.name === "reservation.walk_in")?.inputSchema as {
      properties: Record<string, unknown>;
    };
    expect(walkIn.properties.reconfirmation).toBeUndefined();
  });

  it("accepts a bounded booking note on create, walk-in and modify", async () => {
    const { tools } = await client.listTools();
    for (const name of ["reservation.create", "reservation.walk_in", "reservation.modify"]) {
      const schema = tools.find((t) => t.name === name)?.inputSchema as {
        properties: Record<string, { type?: string; maxLength?: number; description?: string }>;
      };
      const commentary = schema.properties.commentary;
      expect(commentary.type).toBe("string");
      expect(commentary.maxLength).toBe(500);
      expect(commentary.description).toContain("Never put allergies");
    }
  });

  it("tells the caller that seating needs a table", async () => {
    const { tools } = await client.listTools();
    const description = tools.find((t) => t.name === "reservation.status")?.description ?? "";
    expect(description).toContain("table_required");
    expect(description).toContain("reservation.modify");
    expect(description).toContain("table_occupied");
    expect(description).toContain("not_today");
    expect(tools.find((t) => t.name === "reservation.walk_in")?.description).toContain("not_today");
  });

  it.each([
    ["the guests merged into it", "merged into it"],
    ["bookings with the same contact under another guest", "same email or phone, whichever guest"],
    ["that there is no way back", "It cannot be undone."],
    ["the waitlist", "whichever guest it is linked to, and the venue's waitlist entries with the same contact."],
    [
      "what a booking keeps and what it loses",
      "An erased reservation keeps its date, time, party size, status, service, zone and who made it, and loses its guest name, contact, language, consent, note, allergies and diets, rating, reconfirmation and late notice; its guest link stops working.",
    ],
    ["the undo of a merge", "A merge can no longer be undone"],
    ["what a principal leaves", "does not touch the waitlist"],
    ["the blocklist, which stays", "Blocklist entries stay, and blocklistEntriesKept counts those of the erased guest."],
    ["until when what was cleared is sealed", "and blockedUntil: where the law asks for it the engine seals the cleared values"],
  ])("says before an erasure what it takes: %s", async (_, words) => {
    const { tools } = await client.listTools();
    expect(tools.find((t) => t.name === "reservation.erasure")!.description).toContain(words);
  });

  it("tells the caller that the waitlist cannot hold a place for a later night", async () => {
    const { tools } = await client.listTools();
    const description = tools.find((t) => t.name === "waitlist.add")?.description ?? "";
    expect(description).toContain("takes no date or time");
    expect(description).toContain("Do not use it for a later night");
  });

  it("accepts a rating from 1 to 5 on create, walk-in and modify", async () => {
    const { tools } = await client.listTools();
    for (const name of ["reservation.create", "reservation.walk_in", "reservation.modify"]) {
      const schema = tools.find((t) => t.name === name)?.inputSchema as {
        properties: Record<string, { minimum?: number; maximum?: number; type?: unknown; anyOf?: unknown }>;
      };
      const rating = schema.properties.rating;
      expect(rating).toBeDefined();
      expect(JSON.stringify(rating)).toContain('"minimum":1');
      expect(JSON.stringify(rating)).toContain('"maximum":5');
    }
  });
});

describe("reservation.availability_explain (C113)", () => {
  const NAME = "reservation.availability_explain";
  const ASK = { venueId: "v", date: "2026-11-12", time: "17:00", partySize: 2 };

  it("sends the question to the explain read and returns the answer unchanged", async () => {
    const res = await client.callTool({ name: NAME, arguments: ASK });
    expect(sent.at(-1)).toEqual({
      path: "/v1/venues/v/availability/explain?date=2026-11-12&time=17%3A00&partySize=2",
      key: undefined,
    });
    expect(JSON.parse((res.content as { text: string }[])[0]!.text)).toEqual(EXPLANATION);
    await client.callTool({ name: NAME, arguments: { ...ASK, zone: "Terraza" } });
    expect(sent.at(-1)!.path).toBe("/v1/venues/v/availability/explain?date=2026-11-12&time=17%3A00&partySize=2&zone=Terraza");
  });

  it("refuses an argument it does not list, or a malformed one, and sends nothing", async () => {
    const before = sent.length;
    for (const extra of [{ guestContact: "ana@example.com" }, { date: "12/11/2026" }, { time: "5pm" }, { partySize: 0 }, { partySize: 1.5 }]) {
      const res = await client.callTool({ name: NAME, arguments: { ...ASK, ...extra } }).catch((e) => e);
      expect(res instanceof Error || res.isError === true, JSON.stringify(extra)).toBe(true);
    }
    expect(sent.length).toBe(before);
  });

  it("says what the answer does not promise, and nothing about a list or rule on a person", async () => {
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === NAME)!;
    const text = JSON.stringify(tool);
    expect(tool.description).toContain("holds nothing");
    expect(tool.description).toContain("does not depend on who the guest is");
    expect(text).toContain("venue.list");
    expect(text).not.toMatch(/block ?list|blocked guest|declin|ban(ned)?\b/i);
    expect((tool.inputSchema as { required?: string[] }).required).toEqual(["venueId", "date", "time", "partySize"]);
  });
});

describe("reservation.list", () => {
  it("says it lists only the key's own reservations and names the reads for the whole venue", async () => {
    const { tools } = await client.listTools();
    const description = tools.find((t) => t.name === "reservation.list")?.description ?? "";
    expect(description).toContain("this key's principal");
    expect(description).toContain("reservation.agenda");
    expect(description).toContain("reservation.search");
  });
});

describe("times after midnight (C36)", () => {
  const find = async (name: string) => {
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === name)!;
    const schema = tool.inputSchema as { properties: Record<string, { description?: string }> };
    return { description: tool.description ?? "", date: schema.properties.date.description ?? "" };
  };

  it("tells the caller to book a slot with the slot's own date", async () => {
    expect((await find("reservation.availability")).description).toContain("send the slot's date");
    expect((await find("reservation.availability")).date).toContain("day the service opens");
    for (const name of ["reservation.create", "reservation.walk_in"]) {
      expect((await find(name)).description, name).toContain("send that slot's date");
    }
  });

  it("says on the date argument which date a time after midnight takes, with or without availability", async () => {
    for (const name of ["reservation.create", "reservation.walk_in"]) {
      const { date } = await find(name);
      expect(date, name).toContain("00:30 on Friday night takes Saturday's date");
      expect(date, name).toContain("serviceDate");
    }
  });
});

describe("waitlist dates (C76)", () => {
  it("sends waitlist.list's optional date as the query parameter, and nothing without it", async () => {
    await client.callTool({ name: "waitlist.list", arguments: { venueId: "v" } });
    expect(sent.at(-1)!.path).toBe("/v1/venues/v/waitlist");
    await client.callTool({ name: "waitlist.list", arguments: { venueId: "v", date: "2026-12-24" } });
    expect(sent.at(-1)!.path).toBe("/v1/venues/v/waitlist?date=2026-12-24");
    const before = sent.length;
    const bad = await client.callTool({ name: "waitlist.list", arguments: { venueId: "v", date: "24/12/2026" } });
    expect(bad.isError).toBe(true);
    expect(sent.length).toBe(before);
  });

  it("describes the four entry fields and the seat rule", async () => {
    const { tools } = await client.listTools();
    const list = tools.find((t) => t.name === "waitlist.list")!;
    for (const word of ["windowStart", "windowEnd", "source", "date"]) expect(list.description).toContain(word);
    expect((list.inputSchema as { required?: string[] }).required ?? []).not.toContain("date");
    expect(tools.find((t) => t.name === "waitlist.seat")!.description).toContain("invalid_transition");
  });
});

describe("guest fields", () => {
  const lastGuest = () => (bodies.at(-1) as { guest: Record<string, unknown> }).guest;
  const BOOKING = { venueId: "v", date: "2026-11-12", time: "21:00", partySize: 2 };

  it("keeps the flat guestName and guestContact working on create, walk-in and waitlist.add", async () => {
    for (const [name, base] of [
      ["reservation.create", BOOKING],
      ["reservation.walk_in", { venueId: "v", partySize: 2 }],
      ["waitlist.add", { venueId: "v", partySize: 2 }],
    ] as const) {
      const res = await client.callTool({ name, arguments: { ...base, guestName: "Ana", guestContact: "ana@example.com" } });
      expect(res.isError, name).toBeFalsy();
      expect(lastGuest(), name).toMatchObject({ name: "Ana", contact: "ana@example.com" });
    }
  });

  it("maps a guest object to the same booking guest on create, walk-in and waitlist.add", async () => {
    for (const [name, base] of [
      ["reservation.create", BOOKING],
      ["reservation.walk_in", { venueId: "v", partySize: 2 }],
      ["waitlist.add", { venueId: "v", partySize: 2 }],
    ] as const) {
      const res = await client.callTool({ name, arguments: { ...base, guest: { name: "Ana", contact: "ana@example.com" } } });
      expect(res.isError, name).toBeFalsy();
      expect(lastGuest(), name).toMatchObject({ name: "Ana", contact: "ana@example.com" });
    }
  });

  it("maps guest.consent on create and modify", async () => {
    await client.callTool({ name: "reservation.create", arguments: { ...BOOKING, guest: { name: "Ana", consent: "granted" } } });
    expect(lastGuest()).toMatchObject({ name: "Ana", consent: "granted" });
    await client.callTool({ name: "reservation.modify", arguments: { venueId: "v", id: "r", guest: { consent: "denied" } } });
    expect(lastGuest()).toEqual({ consent: "denied" });
  });

  it("fails loudly on an unknown argument and creates nothing", async () => {
    const before = sent.length;
    for (const [name, base] of [
      ["reservation.create", BOOKING],
      ["reservation.walk_in", { venueId: "v", partySize: 2 }],
      ["reservation.modify", { venueId: "v", id: "r" }],
      ["waitlist.add", { venueId: "v", partySize: 2 }],
    ] as const) {
      const res = await client.callTool({ name, arguments: { ...base, guestEmail: "ana@example.com" } }).catch((e) => e);
      const text = JSON.stringify(res);
      expect(res instanceof Error || (res as { isError?: boolean }).isError, name).toBeTruthy();
      expect(text, name).toContain("guestEmail");
    }
    const res = await client.callTool({ name: "reservation.create", arguments: { ...BOOKING, guest: { name: "Ana", phone: "1" } } }).catch((e) => e);
    expect(JSON.stringify(res)).toContain("phone");
    expect(sent.length).toBe(before);
  });

  it("fails when guest and the flat fields disagree, and accepts them when they agree", async () => {
    const before = sent.length;
    const bad = await client.callTool({ name: "reservation.create", arguments: { ...BOOKING, guestName: "Bo", guest: { name: "Ana" } } });
    expect(bad.isError).toBe(true);
    expect(JSON.stringify(bad)).toContain("guest.name and guestName disagree");
    expect(sent.length).toBe(before);
    const good = await client.callTool({ name: "reservation.create", arguments: { ...BOOKING, guestName: "Ana", guest: { name: "Ana" } } });
    expect(good.isError).toBeFalsy();
  });

  it("lists guest as an object next to the flat fields, with idempotencyKey still optional", async () => {
    const { tools } = await client.listTools();
    for (const name of ["reservation.create", "reservation.walk_in", "waitlist.add"]) {
      const schema = tools.find((t) => t.name === name)?.inputSchema as { properties: Record<string, { type?: string }>; required?: string[] };
      expect(schema.properties.guest.type, name).toBe("object");
      expect(schema.properties.guestName, name).toBeDefined();
      expect(schema.required ?? [], name).not.toContain("idempotencyKey");
    }
  });
});

describe("idempotency key on the wire", () => {
  async function keysSent(name: string, args: Record<string, unknown>) {
    sent.length = 0;
    for (let i = 0; i < 2; i++) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError, name).toBeFalsy();
    }
    return sent.map((r) => r.key);
  }

  it("sends the caller's key unchanged on a retry, for every keyed write", async () => {
    for (const [name, args] of KEYED_WRITES) {
      expect(await keysSent(name, { ...args, idempotencyKey: `retry-${name}` }), name).toEqual([
        `retry-${name}`,
        `retry-${name}`,
      ]);
    }
  });

  it("sends a fresh key per call when the caller omits it", async () => {
    for (const [name, args] of KEYED_WRITES) {
      const [first, second] = await keysSent(name, args);
      expect(first, name).toMatch(/^[0-9a-f-]{36}$/);
      expect(second, name).toMatch(/^[0-9a-f-]{36}$/);
      expect(first, name).not.toBe(second);
    }
  });
});

describe("tool error text", () => {
  const text = (err: unknown) => fail(err).content[0]!.text;
  const first = (err: unknown) => text(err).split("\n")[0];

  it("keeps the prefix, appends the retry hint and says what to do next", () => {
    expect(first(new ApiError("slot_taken", 409, false))).toBe("API error 409: slot_taken (not retryable)");
    expect(first(new ApiError("transient", 500, true))).toBe("API error 500: transient (retryable)");
    expect(text(new ApiError("slot_taken", 409, false))).toContain("\nNext: Nothing was written");
  });

  it("omits the suffix when the server sent no retryable field", () => {
    expect(first(new ApiError("slot_taken", 409))).toBe("API error 409: slot_taken");
  });

  it("reads retryable from the HTTP error body and leaves it unknown when absent", async () => {
    const reply = (body: unknown, status: number) =>
      vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body), { status }));
    reply({ code: "rate_limited", message: "x", retryable: true }, 429);
    await expect(request("/x")).rejects.toMatchObject({ code: "rate_limited", status: 429, retryable: true });
    reply({ code: "slot_taken", message: "x" }, 409);
    await expect(request("/x")).rejects.toMatchObject({ code: "slot_taken", retryable: undefined });
    vi.unstubAllGlobals();
  });

  // C101: the night parameters travel as query parameters, and the date ones are no longer required.
  it.each([
    ["reservation.agenda", { night: "2026-12-25" }, "/v1/venues/v/agenda?night=2026-12-25"],
    ["reservation.agenda", { date: "2026-12-25" }, "/v1/venues/v/agenda?date=2026-12-25"],
    [
      "reservation.search",
      { nightStart: "2026-12-25", nightEnd: "2026-12-26", status: ["booked"] },
      "/v1/venues/v/reservations/search?nightStart=2026-12-25&nightEnd=2026-12-26&status=booked",
    ],
    [
      "reservation.search",
      { dateStart: "2026-12-25", dateEnd: "2026-12-26" },
      "/v1/venues/v/reservations/search?dateStart=2026-12-25&dateEnd=2026-12-26",
    ],
  ])("sends %s %o as the query", async (name, args, path) => {
    sent.length = 0;
    const result = await client.callTool({ name, arguments: { venueId: "v", ...args } });
    expect(result.isError).toBeFalsy();
    expect(sent.map((s) => s.path)).toEqual([path]);
  });

  it("requires only the venue on the two reads that take a date or a night", async () => {
    const { tools } = await client.listTools();
    for (const name of ["reservation.agenda", "reservation.search"]) {
      expect(tools.find((t) => t.name === name)?.inputSchema.required, name).toEqual(["venueId"]);
    }
  });
});

describe("finding the venue and reading the floor (C106, C107)", () => {
  const text = (res: unknown) => JSON.parse((res as { content: { text: string }[] }).content[0]!.text);

  it("tells the assistant to call venue.list first, in the server instructions and in every venueId", async () => {
    expect(client.getInstructions()).toContain("Call venue.list first");
    expect(client.getInstructions()).toContain("never join tables of two zones");
    const { tools } = await client.listTools();
    const list = tools.find((t) => t.name === "venue.list")!;
    expect(list.description).toContain("Call this first");
    expect(list.description).toContain("Never guess a venueId");
    const withVenue = tools.filter((t) => (t.inputSchema as { properties: Record<string, unknown> }).properties.venueId);
    expect(withVenue.length).toBe(CONTRACT_TOOLS.length - 1);
    for (const tool of withVenue) {
      const venueId = (tool.inputSchema as { properties: Record<string, { description?: string }> }).properties.venueId;
      expect(venueId.description, tool.name).toContain("venue.list");
      expect(venueId.description, tool.name).toContain("Never guess");
    }
  });

  it("lists the key's venues as the API returns them", async () => {
    sent.length = 0;
    const res = await client.callTool({ name: "venue.list", arguments: {} });
    expect(res.isError).toBeFalsy();
    expect(sent.map((s) => s.path)).toEqual(["/v1/venues"]);
    expect(text(res)).toEqual(VENUES);
  });

  it("sends the moment as the floor query and returns no guest name or layout", async () => {
    sent.length = 0;
    const res = await client.callTool({ name: "venue.floor", arguments: { venueId: "v", night: "2026-12-04", time: "21:30" } });
    expect(res.isError).toBeFalsy();
    expect(sent.map((s) => s.path)).toEqual(["/v1/venues/v/floor?night=2026-12-04&time=21%3A30"]);
    expect(text(res)).toEqual({
      tables: [
        { id: "t1", name: "Mesa 1", seats: 2, zone: "Sala", occupied: true, reservationId: "r1", partySize: 2, overdueMinutes: 25 },
        { id: "t2", name: "Mesa 2", seats: 4, zone: "Terraza", occupied: false },
      ],
    });
    expect(JSON.stringify(res)).not.toContain("Ana Ruiz");
    await client.callTool({ name: "venue.floor", arguments: { venueId: "v" } });
    expect(sent.at(-1)!.path).toBe("/v1/venues/v/floor");
  });

  it("refuses a malformed moment without calling the API", async () => {
    const before = sent.length;
    for (const args of [{ night: "04/12/2026" }, { date: "2026-12-4" }, { time: "9:30" }]) {
      const res = await client.callTool({ name: "venue.floor", arguments: { venueId: "v", ...args } }).catch((e) => e);
      expect(res instanceof Error || (res as { isError?: boolean }).isError, JSON.stringify(args)).toBeTruthy();
    }
    expect(sent.length).toBe(before);
  });

  it("says what free means and that it is not bookable", async () => {
    const { tools } = await client.listTools();
    const description = tools.find((t) => t.name === "venue.floor")!.description ?? "";
    expect(description).toContain("booked or seated");
    expect(description).toContain("until staff mark it attended or the venue's day ends");
    expect(description).toContain("overdueMinutes");
    expect(description).toContain("Free is not bookable");
    expect(description).toContain("reservation.availability");
  });
});

describe("an agent moves a booking (C141)", () => {
  const BOOKING = { venueId: "v", id: "r" };
  const refused = async (name: string, args: Record<string, unknown>) => {
    const before = sent.length;
    const res = await client.callTool({ name, arguments: args });
    expect(res.isError, JSON.stringify(args)).toBe(true);
    expect(sent.length, JSON.stringify(args)).toBe(before);
    return (res.content as { text: string }[])[0]!.text;
  };

  it("sends the new slot, the zone, notifyGuest and the version unchanged to the HTTP modify", async () => {
    const move = { date: "2026-11-13", time: "22:00", zone: "", notifyGuest: false, version: 4 };
    const res = await client.callTool({ name: "reservation.modify", arguments: { ...BOOKING, ...move } });
    expect(res.isError).toBeFalsy();
    expect(sent.at(-1)!.path).toBe("/v1/venues/v/reservations/r/modify");
    expect(bodies.at(-1)).toEqual(move);
  });

  it("refuses a change of date, time, zone, party size, tables or note without a version, and sends nothing", async () => {
    const changes = { date: "2026-11-13", time: "22:00", zone: "Terraza", partySize: 3, tables: ["t1"], commentary: "" };
    for (const [field, value] of Object.entries(changes)) {
      expect(await refused("reservation.modify", { ...BOOKING, [field]: value }), field).toContain(`version is required with ${field}`);
    }
  });

  it("refuses a malformed date or time and a version below 1", async () => {
    for (const [field, value] of [["date", "13/11/2026"], ["time", "10pm"], ["version", 0]] as const) {
      expect(await refused("reservation.modify", { ...BOOKING, version: 1, [field]: value })).toContain(field);
    }
  });

  it("asks availability and the explanation about moving a reservation", async () => {
    const ask = { venueId: "v", date: "2026-11-12", partySize: 2, reservationId: "r" };
    await client.callTool({ name: "reservation.availability", arguments: { ...ask, zone: "Terraza" } });
    expect(sent.at(-1)!.path).toBe("/v1/venues/v/availability?date=2026-11-12&partySize=2&reservationId=r&zone=Terraza");
    await client.callTool({ name: "reservation.availability_explain", arguments: { ...ask, time: "17:00" } });
    expect(sent.at(-1)!.path).toBe("/v1/venues/v/availability/explain?date=2026-11-12&time=17%3A00&partySize=2&reservationId=r");
  });

  it("refuses a zone without a reservation and an argument availability does not list", async () => {
    const ask = { venueId: "v", date: "2026-11-12", partySize: 2 };
    expect(await refused("reservation.availability", { ...ask, zone: "Terraza" })).toContain("zone works only with reservationId");
    expect(await refused("reservation.availability", { ...ask, resevationId: "r" })).toContain("resevationId");
  });

  it("says after reservation_changed what to do next", () => {
    expect(fail(new ApiError("reservation_changed", 409, false)).content[0].text).toBe(
      "API error 409: reservation_changed (not retryable)\nNext: this call wrote nothing. Read the reservation again with reservation.get. If it already shows your change, stop. If someone else changed what you were changing, ask the person before you send yours. Otherwise send the change with the new version.",
    );
  });
});

describe("guest running late through reservation.modify (C126)", () => {
  it("sends lateMinutes, null and version unchanged to the HTTP modify", async () => {
    for (const lateMinutes of [1, 30, null]) {
      const res = await client.callTool({ name: "reservation.modify", arguments: { venueId: "v", id: "r", lateMinutes, version: 4 } });
      expect(res.isError).toBeFalsy();
      expect(bodies.at(-1)).toMatchObject({ lateMinutes, version: 4 });
    }
    await client.callTool({ name: "reservation.modify", arguments: { venueId: "v", id: "r", rating: 5 } });
    expect(bodies.at(-1)).toEqual({ rating: 5 });
  });

  it("refuses a value outside 1 to 30 or a non-integer without calling the API", async () => {
    const before = sent.length;
    for (const lateMinutes of [0, 31, 1.5, "10", true]) {
      const res = await client.callTool({ name: "reservation.modify", arguments: { venueId: "v", id: "r", lateMinutes } }).catch((e) => e);
      expect(res instanceof Error || (res as { isError?: boolean }).isError, String(lateMinutes)).toBeTruthy();
    }
    expect(sent.length).toBe(before);
  });

  it("adds no tool: no acknowledge, still 21", async () => {
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(21);
    expect(tools.some((t) => /acknowledge|late/i.test(t.name))).toBe(false);
  });

  it("says the notice does not hold the table and counts from the reserved start", async () => {
    const { tools } = await client.listTools();
    const modify = tools.find((t) => t.name === "reservation.modify")!;
    const description = modify.description ?? "";
    expect(description).toContain("Never promise that the table is held");
    expect(description).toContain("staff app");
    expect(description).toContain("commentary");
    const props = (modify.inputSchema as { properties: Record<string, { description?: string }> }).properties;
    expect(props.lateMinutes.description).toContain("reserved start");
    expect(props.lateMinutes.description).toContain("not from now");
    expect(props.version).toBeDefined();
  });

  it("names the fields of details.fields in the tool error and never a value", async () => {
    const res = await client.callTool({ name: "reservation.modify", arguments: { venueId: "v", id: "late-bad", lateMinutes: 10 } });
    expect(res.isError).toBe(true);
    const text = JSON.stringify(res);
    expect(text).toContain("API error 400: invalid_request (not retryable) (fields: lateMinutes invalid, rating)");
    expect(text).not.toContain("secret@example.com");
    expect(text).not.toContain("out_of_range");
  });

  it("fail() says of each field whether it is missing or wrong", () => {
    const fields = [{ path: "lateMinutes", problem: "invalid" as const }, { path: "version", problem: "missing" as const }];
    expect(fail(new ApiError("invalid_request", 400, false, { fields })).content[0].text.split("\n")[0]).toBe(
      "API error 400: invalid_request (not retryable) (fields: lateMinutes invalid, version missing)",
    );
  });
});

describe("notificationsChoice in venue.setConfig (ADR-0041, C115)", () => {
  it("sends each value unchanged to PUT config and omits it when absent", async () => {
    for (const notificationsChoice of ["on", "off", "default"]) {
      const res = await client.callTool({ name: "venue.setConfig", arguments: { venueId: "v", notificationsChoice } });
      expect(res.isError).toBeFalsy();
      expect(sent.at(-1)?.path).toBe("/v1/venues/v/config");
      expect(bodies.at(-1)).toMatchObject({ notificationsChoice });
    }
    await client.callTool({ name: "venue.setConfig", arguments: { venueId: "v", enabled: true } });
    expect(bodies.at(-1)).not.toHaveProperty("notificationsChoice");
  });

  it("refuses any other value before calling the API", async () => {
    const before = sent.length;
    for (const notificationsChoice of ["ON", "auto", "", true, null, 1]) {
      const res = await client.callTool({ name: "venue.setConfig", arguments: { venueId: "v", notificationsChoice } }).catch((e) => e);
      expect(res instanceof Error || (res as { isError?: boolean }).isError, String(notificationsChoice)).toBeTruthy();
    }
    expect(sent.length).toBe(before);
  });

  it("reads the config as the API returns it", async () => {
    const res = await client.callTool({ name: "venue.getConfig", arguments: { venueId: "v" } });
    expect(res.isError).toBeFalsy();
    expect(sent.at(-1)?.path).toBe("/v1/venues/v/config");
    const { tools } = await client.listTools();
    const description = tools.find((t) => t.name === "venue.getConfig")?.description ?? "";
    expect(description).toContain("emailDefault");
    expect(description).toContain("capabilities.defaultsGuestEmail");
  });

  it("says no tool confirms the identity and that an integrator writes off, with 21 tools", async () => {
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(21);
    const set = tools.find((t) => t.name === "venue.setConfig")!;
    const description = set.description ?? "";
    expect(description).toContain("No tool confirms");
    expect(description).toContain("staff app");
    expect(description).toContain("notificationsChoice off");
    expect(description).toContain("admin key");
    const props = (set.inputSchema as { properties: Record<string, { enum?: string[] }> }).properties;
    expect(props.notificationsChoice.enum).toEqual(["on", "off", "default"]);
  });
});

describe("venueId and id stay one path segment", () => {
  const ESCAPES = ["x/../../keys", "../online-booking", "r1/self-service-link#", "x?y", "x#y", "..%2F..%2Fkeys", "..", ".", "x\\..\\keys", "x y", ""];
  // Every tool that puts venueId, or venueId and id, in the API path, with the other arguments it needs.
  const PATH_TOOLS = Object.entries(GOOD_CALLS)
    .filter(([, args]) => "venueId" in args)
    .map(([name, args]) => [name, args, "id" in args] as const);

  it("encodes every interpolated value as one segment", () => {
    expect(apiPath`/v1/venues/${"v"}/reservations/${"x/../../keys"}`).toBe("/v1/venues/v/reservations/x%2F..%2F..%2Fkeys");
    expect(apiPath`/v1/venues/${"v"}/reservations/${"r1/self-service-link#"}/cancel`).toBe(
      "/v1/venues/v/reservations/r1%2Fself-service-link%23/cancel",
    );
    expect(apiPath`/v1/venues/${"x?y"}/waitlist`).toBe("/v1/venues/x%3Fy/waitlist");
    expect(apiPath`/v1/venues/${"..%2F"}/config`).toBe("/v1/venues/..%252F/config");
  });

  it("the base tool calls still reach their own route", async () => {
    for (const [name, args] of PATH_TOOLS) {
      sent.length = 0;
      const res = await client.callTool({ name, arguments: args });
      expect(res.isError, name).toBeFalsy();
      expect(sent.length, name).toBe(1);
      expect(sent[0].path.startsWith("/v1/venues/v/"), name).toBe(true);
    }
  });

  it("refuses an escaping venueId or id before calling the API, without echoing it", async () => {
    for (const [name, args, takesId] of PATH_TOOLS) {
      for (const field of takesId ? ["venueId", "id"] : ["venueId"]) {
        for (const value of ESCAPES) {
          sent.length = 0;
          const res = await client.callTool({ name, arguments: { ...args, [field]: value } });
          const label = `${name} ${field}=${JSON.stringify(value)}`;
          expect(res.isError, label).toBe(true);
          expect(sent, label).toEqual([]);
          const text = (res.content as { text: string }[]).map((c) => c.text).join("\n");
          expect(text, label).toContain(field);
          if (value.length > 2) expect(text, label).not.toContain(value);
        }
      }
    }
  });

  it("keeps ids of the shapes the API and seeds use", async () => {
    for (const id of ["3f2b8c1e-7a4d-4e9b-9c1a-2b3c4d5e6f70", "v-1", "accepting-1", "demo_venue.2"]) {
      sent.length = 0;
      const res = await client.callTool({ name: "reservation.get", arguments: { venueId: id, id } });
      expect(res.isError, id).toBeFalsy();
      expect(sent.map((r) => r.path), id).toEqual([`/v1/venues/${id}/reservations/${id}`]);
    }
  });
});

type Schema = { properties?: Record<string, Schema>; items?: Schema; anyOf?: Schema[] };

/** Every object a tool's schema declares below its arguments, with a way to put a value in that place. */
function nestedObjects(schema: Schema, path: string[] = [], wrap = (value: unknown) => value): { path: string; names: string[]; wrap: (value: unknown) => unknown }[] {
  const here = path.length > 0 && schema.properties ? [{ path: path.join("."), names: Object.keys(schema.properties), wrap }] : [];
  return [
    ...here,
    ...Object.entries(schema.properties ?? {}).flatMap(([name, child]) => nestedObjects(child, [...path, name], (v) => wrap({ [name]: v }))),
    ...(schema.items ? nestedObjects(schema.items, [...path, "0"], (v) => wrap([v])) : []),
    ...(schema.anyOf ?? []).flatMap((child) => nestedObjects(child, path, wrap)),
  ];
}

describe("an argument a tool does not list (C142)", () => {
  const listed = async () => (await client.listTools()).tools.map((t) => ({ name: t.name, schema: t.inputSchema as Schema }));
  const textOf = (res: unknown) => (res as { content: { text: string }[] }).content[0]!.text;

  /** The call is refused before the API, and the error names what was not listed and what is. */
  async function refused(name: string, args: Record<string, unknown>, unknown: string[], allowed: string[]) {
    const before = sent.length;
    const res = await client.callTool({ name, arguments: args });
    const label = `${name} ${JSON.stringify(args)}`;
    expect(res.isError, label).toBe(true);
    expect(sent.length, label).toBe(before);
    for (const key of unknown) expect(textOf(res), label).toContain(JSON.stringify(key));
    expect(textOf(res), label).toContain(`(allowed: ${allowed.join(", ") || "none"})`);
    return textOf(res);
  }

  it("covers every tool the server lists", async () => {
    expect((await listed()).map((t) => t.name).sort()).toEqual(Object.keys(GOOD_CALLS).sort());
  });

  it("still takes each tool's call without it, and makes one API call", async () => {
    for (const { name } of await listed()) {
      const before = sent.length;
      const res = await client.callTool({ name, arguments: GOOD_CALLS[name] });
      expect(res.isError, `${name}: ${textOf(res)}`).toBeFalsy();
      expect(sent.length, name).toBe(before + 1);
    }
    expect((await client.callTool({ name: "venue.list" })).isError).toBeFalsy();
  });

  it("refuses zzz next to the good arguments, on every tool", async () => {
    for (const { name, schema } of await listed()) {
      await refused(name, { ...GOOD_CALLS[name], zzz: 1 }, ["zzz"], Object.keys(schema.properties ?? {}));
    }
  });

  it("refuses a name one letter or one capital away from a listed one, on every tool", async () => {
    for (const { name, schema } of await listed()) {
      const names = Object.keys(schema.properties ?? {});
      for (const real of names) {
        const capital = real[0]!.toUpperCase() + real.slice(1);
        for (const near of [capital, real.toLowerCase(), `${real.slice(0, -1)}q`, `${real}s`]) {
          if (names.includes(near)) continue;
          const { [real]: value = "x", ...rest } = GOOD_CALLS[name]!;
          await refused(name, { ...rest, [near]: value }, [near], names);
        }
      }
    }
  });

  it("takes random_string, and sends nothing of it, only on a tool with no arguments", async () => {
    const tools = await listed();
    const bare = tools.filter((t) => Object.keys(t.schema.properties ?? {}).length === 0).map((t) => t.name);
    expect(bare).toContain("venue.list");
    for (const { name, schema } of tools) {
      const names = Object.keys(schema.properties ?? {});
      if (!bare.includes(name)) {
        await refused(name, { ...GOOD_CALLS[name], random_string: "x" }, ["random_string"], names);
        continue;
      }
      sent.length = 0;
      const res = await client.callTool({ name, arguments: { random_string: "x" } });
      expect(res.isError, `${name}: ${textOf(res)}`).toBeFalsy();
      expect(sent.map((r) => r.path), name).toEqual(["/v1/venues"]);
      expect(bodies.at(-1), name).toEqual({});
      for (const other of ["Random_string", "random_strings", "zzz"]) {
        await refused(name, { random_string: "x", [other]: "x" }, [other], []);
      }
    }
    await refused("reservation.create", { ...GOOD_CALLS["reservation.create"], guest: { random_string: "x" } }, ["random_string"], ["name", "contact", "consent"]);
  });

  it("repeats no value it was sent, only names", async () => {
    const SECRET = "secret-value@example.com";
    const NUMBER = 8675309;
    const values = [SECRET, NUMBER, { [SECRET]: SECRET }, [SECRET]];
    const silent = async (name: string, args: Record<string, unknown>) => {
      const res = await client.callTool({ name, arguments: args });
      const label = `${name} ${JSON.stringify(args)}`;
      expect(res.isError, label).toBe(true);
      expect(textOf(res), label).not.toContain(SECRET);
      expect(textOf(res), label).not.toContain(String(NUMBER));
    };
    for (const { name, schema } of await listed()) {
      for (const value of values) await silent(name, { ...GOOD_CALLS[name], zzz: value });
      for (const nested of nestedObjects(schema)) {
        await silent(name, { ...GOOD_CALLS[name], ...(nested.wrap({ zzz: SECRET }) as object) });
      }
    }
    await silent("venue.setConfig", { venueId: "v", blockedDates: [{ from: SECRET, To: NUMBER }] });
  });

  it("names every unknown argument when there are several", async () => {
    for (const { name, schema } of await listed()) {
      await refused(name, { ...GOOD_CALLS[name], zzz: 1, guestID: "g", extra: null }, ["zzz", "guestID", "extra"], Object.keys(schema.properties ?? {}));
    }
  });

  it("refuses it inside every nested object, and says where", async () => {
    const found: string[] = [];
    for (const { name, schema } of await listed()) {
      for (const nested of nestedObjects(schema)) {
        found.push(`${name} ${nested.path}`);
        const args = { ...GOOD_CALLS[name], ...(nested.wrap({ zzz: 1 }) as object) };
        const text = await refused(name, args, ["zzz"], nested.names);
        expect(text, `${name} ${nested.path}`).toContain(` at ${nested.path.replace(/\.0\b/g, "[0]")}`);
      }
    }
    expect(found).toEqual(
      expect.arrayContaining([
        "reservation.create guest",
        "reservation.walk_in guest",
        "reservation.modify guest",
        "waitlist.add guest",
        "venue.setConfig blockedDates.0",
      ]),
    );
  });

  it("names a mistyped key of a blocked range, and still takes dates and ranges", async () => {
    const day = "2026-12-25";
    await refused("venue.setConfig", { venueId: "v", blockedDates: [day, { from: day, To: day }] }, ["To"], ["from", "to"]);
    await refused("venue.setConfig", { venueId: "v", blockedDates: [{ from: day, to: day, zzz: 1 }] }, ["zzz"], ["from", "to"]);
    const res = await client.callTool({ name: "venue.setConfig", arguments: { venueId: "v", blockedDates: [day, { from: day, to: day }] } });
    expect(res.isError).toBeFalsy();
    expect(bodies.at(-1)).toEqual({ blockedDates: [day, { from: day, to: day }] });
  });
});

describe("a write without an idempotencyKey (C143)", () => {
  const coded = (status: number, code: string, retryable: boolean) => ({ status, body: JSON.stringify({ code, retryable }) });
  const FAILURES = [
    ...Object.keys(NEXT).flatMap((code) => [coded(409, code, false), coded(503, code, true)]),
    coded(409, "brand_new_code", false),
    coded(503, "brand_new_code", true),
    { status: 200, body: "<html>" },
    { status: 429, body: "<html>", headers: { "retry-after": "9" } },
    "lost" as const,
  ];

  afterAll(() => {
    failure = undefined;
  });

  // A new write tool is covered with no change here: GOOD_CALLS has to name it (see "covers every tool").
  it("is never told, by a hint or by a Next, to send it again before reading what it wrote", async () => {
    const { tools } = await client.listTools();
    const reads = tools.filter((t) => t.annotations?.readOnlyHint && t.name !== "venue.list").map((t) => t.name);
    const keyless = tools.filter(
      (t) => !t.annotations?.readOnlyHint && !(t.inputSchema as { properties: Record<string, unknown> }).properties.idempotencyKey,
    );
    expect(keyless.map((t) => t.name)).toEqual(expect.arrayContaining(["venue.setConfig", "reservation.erasure"]));

    for (const { name, annotations } of keyless) {
      // A client may repeat a tool marked idempotent on its own, with no Next read at all.
      expect(annotations?.idempotentHint, name).toBe(false);
      for (const met of FAILURES) {
        failure = met;
        const res = (await client.callTool({ name, arguments: GOOD_CALLS[name] })) as { isError?: boolean; content: { text: string }[] };
        const label = `${name} ${JSON.stringify(met)}: ${res.content[0]!.text}`;
        expect(res.isError, label).toBe(true);
        const next = res.content[0]!.text.split("\nNext: ")[1];
        expect(next, label).toBeDefined();
        const again = next!.search(/\b(send|resend|repeat|retry)\b/i);
        if (again >= 0) expect(reads.some((read) => next!.slice(0, again).includes(read)), label).toBe(true);
      }
    }
  });
});

