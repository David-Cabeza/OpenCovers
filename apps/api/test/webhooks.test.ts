import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { asc, eq, gt, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import * as schema from "../src/db/schema";
import { services, tables, venues, webhookEndpoints } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { createReservation, getEvents, pruneEvents } from "../src/lib/reservations";
import { erase } from "../src/lib/venue";
import type { ResolvedAddress, TargetPolicy } from "../src/lib/webhook-target";
import {
  backoffMs,
  createWebhook,
  listWebhooks,
  runWebhookDeliveries,
  type DeliveryDeps,
  type WebhookRequest,
  type LanePool,
} from "../src/lib/webhooks";
import { PARK, dropParkTrigger, holdPark, installParkTrigger, parked, settlesOrBlocks, waitUntil } from "./event-park";

const PUBLIC_V4 = "93.184.215.14";
const PUBLIC_V6 = "2606:2800:21f:cb07:6820:80da:af6b:8b2c";

type Verify = (secret: string, rawBody: string, header: string, toleranceSeconds?: number) => boolean;

function documentedVerifier(): Verify {
  const doc = readFileSync(new URL("../../../docs/contract/webhooks.md", import.meta.url), "utf8");
  const snippet = doc.match(/```js\n([\s\S]*?)```/)?.[1];
  if (!snippet) throw new Error("webhooks.md has no js snippet");
  return new Function("require", `${snippet}\nreturn verifyWebhook;`)(createRequire(import.meta.url));
}

class FakeDns {
  records = new Map<string, string[]>();
  set(host: string, ...addresses: string[]) {
    this.records.set(host, addresses);
  }
  resolveHost = async (host: string): Promise<ResolvedAddress[]> => {
    const addresses = this.records.get(host);
    if (!addresses) throw new Error(`ENOTFOUND ${host}`);
    return addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  };
}

type Received = WebhookRequest & { eventId: string; payload: Record<string, unknown> };

class Receiver {
  requests: Received[] = [];
  respond: (request: Received) => number | Promise<number> = () => 200;
  fetch = async (request: WebhookRequest) => {
    const received = {
      ...request,
      eventId: request.headers["opencovers-event-id"],
      payload: JSON.parse(request.body),
    };
    this.requests.push(received);
    await new Promise((resolve) => setImmediate(resolve));
    return { status: await this.respond(received) };
  };
  idsFor(url: string) {
    return this.requests.filter((r) => r.url.href === url).map((r) => r.eventId);
  }
}

class Clock {
  current = new Date(Date.now() + 60_000);
  now = () => this.current;
  advance(ms: number) {
    this.current = new Date(this.current.getTime() + ms);
  }
}

function setup() {
  const dns = new FakeDns();
  dns.set("a.example", PUBLIC_V4);
  dns.set("b.example", PUBLIC_V4);
  dns.set("c.example", PUBLIC_V4);
  const receiver = new Receiver();
  const clock = new Clock();
  const policy: TargetPolicy = { allowInsecure: false, resolveHost: dns.resolveHost };
  const deps: DeliveryDeps = { ...policy, fetch: receiver.fetch, now: clock.now };
  return { dns, receiver, clock, policy, deps };
}

let venueCounter = 0;
async function seedVenue(): Promise<string> {
  const venueId = `wh-${++venueCounter}`;
  await db.insert(venues).values({ id: venueId, timezone: "Europe/Madrid" });
  await db.insert(services).values({ venueId, name: "dinner", openStart: "19:00", openEnd: "23:00" });
  await db.insert(tables).values([{ id: "1", venueId, name: "T1", seats: 4 }]);
  return venueId;
}

let bookingCounter = 0;
async function book(venueId: string, count = 1): Promise<string[]> {
  for (let i = 0; i < count; i++) {
    const n = ++bookingCounter;
    const day = String((n % 28) + 1).padStart(2, "0");
    const month = String(Math.floor(n / 28) % 12 + 1).padStart(2, "0");
    const result = await createReservation(
      db,
      venueId,
      { date: `2027-${month}-${day}`, time: "20:00", durationMinutes: 120, partySize: 2, tableIds: ["1"] },
      `wh-booking-${n}`,
    );
    if (!result.ok) throw new Error(`booking failed: ${result.code}`);
  }
  return (await getEvents(db, venueId, 0, 1000)).map((e) => String(e.id));
}

async function register(venueId: string, url: string, policy: TargetPolicy) {
  const result = await createWebhook(db, venueId, url, policy);
  if (!result.ok) throw new Error(`register failed: ${result.code}`);
  return result.webhook;
}

async function stateOf(venueId: string, id: string) {
  const found = (await listWebhooks(db, venueId)).find((w) => w.id === id);
  if (!found) throw new Error(`no webhook ${id}`);
  return found;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE webhook_endpoints, sent_emails, waitlist, events, venue_sequences, tombstones, idempotency_keys, table_allocations, reservations, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
});

beforeEach(async () => {
  await db.delete(webhookEndpoints);
});

afterAll(() => perRowPool.end());

describe("webhook signature", () => {
  it("verifies with the documented algorithm and fails with a wrong secret or a stale timestamp", async () => {
    const { receiver, policy, deps } = setup();
    const venueId = await seedVenue();
    const hook = await register(venueId, "https://a.example/hook", policy);
    await book(venueId);

    await runWebhookDeliveries(db, deps);

    expect(receiver.requests).toHaveLength(1);
    const [request] = receiver.requests;
    const header = request.headers["opencovers-signature"];
    const verify = documentedVerifier();
    expect(verify(hook.secret, request.body, header)).toBe(true);
    expect(verify("not-the-secret", request.body, header)).toBe(false);
    expect(verify(hook.secret, request.body.replace('"version":1', '"version":2'), header)).toBe(false);
    expect(verify(hook.secret, request.body, header, 0.001)).toBe(false);
  });

  it("sends the thin event payload with the event id header", async () => {
    const { receiver, policy, deps } = setup();
    const venueId = await seedVenue();
    await register(venueId, "https://a.example/hook", policy);
    const [eventId] = await book(venueId);

    await runWebhookDeliveries(db, deps);

    const [request] = receiver.requests;
    expect(request.headers["content-type"]).toBe("application/json");
    expect(request.headers["opencovers-event-id"]).toBe(eventId);
    expect(request.payload).toEqual({
      id: eventId,
      venueId,
      type: "created",
      reservationId: expect.any(String),
      version: 1,
      occurredAt: expect.any(String),
    });
  });
});

describe("webhook ordering and retries", () => {
  it("delivers events strictly in id order and acknowledges each once", async () => {
    const { receiver, policy, deps } = setup();
    const venueId = await seedVenue();
    await register(venueId, "https://a.example/hook", policy);
    const ids = await book(venueId, 4);

    await runWebhookDeliveries(db, deps);
    await runWebhookDeliveries(db, deps);

    expect(receiver.idsFor("https://a.example/hook")).toEqual(ids);
  });

  it("stops at the first failure and backs off per the formula", async () => {
    const { receiver, clock, policy, deps } = setup();
    const venueId = await seedVenue();
    const hook = await register(venueId, "https://a.example/hook", policy);
    const ids = await book(venueId, 3);
    receiver.respond = (r) => (r.eventId === ids[1] ? 500 : 200);

    await runWebhookDeliveries(db, deps);
    expect(receiver.idsFor(hook.url)).toEqual([ids[0], ids[1]]);
    let state = await stateOf(venueId, hook.id);
    expect(state.failures).toBe(1);
    expect(state.lastError).toContain("HTTP 500");
    expect(state.nextAttemptAt).toBe(new Date(clock.current.getTime() + 30_000).toISOString());

    clock.advance(29_000);
    await runWebhookDeliveries(db, deps);
    expect(receiver.requests).toHaveLength(2);

    clock.advance(1_000);
    await runWebhookDeliveries(db, deps);
    expect(receiver.idsFor(hook.url)).toEqual([ids[0], ids[1], ids[1]]);
    state = await stateOf(venueId, hook.id);
    expect(state.failures).toBe(2);
    expect(state.nextAttemptAt).toBe(new Date(clock.current.getTime() + 60_000).toISOString());

    expect([1, 2, 3, 4, 7, 8, 20].map(backoffMs)).toEqual([
      30_000, 60_000, 120_000, 240_000, 1_920_000, 3_600_000, 3_600_000,
    ]);
  });

  it("treats a thrown error such as a timeout as a failure", async () => {
    const { receiver, policy, deps } = setup();
    const venueId = await seedVenue();
    const hook = await register(venueId, "https://a.example/hook", policy);
    await book(venueId);
    receiver.respond = () => {
      throw new Error("timed out after 5000ms");
    };

    await runWebhookDeliveries(db, deps);

    const state = await stateOf(venueId, hook.id);
    expect(state.failures).toBe(1);
    expect(state.lastError).toContain("timed out");
  });

  it("resumes after a failure from the failed event without skipping or repeating acknowledged ones", async () => {
    const { receiver, clock, policy, deps } = setup();
    const venueId = await seedVenue();
    const hook = await register(venueId, "https://a.example/hook", policy);
    const ids = await book(venueId, 3);
    receiver.respond = (r) => (r.eventId === ids[1] ? 503 : 200);
    await runWebhookDeliveries(db, deps);

    receiver.respond = () => 200;
    clock.advance(30_000);
    await runWebhookDeliveries(db, deps);

    expect(receiver.idsFor(hook.url)).toEqual([ids[0], ids[1], ids[1], ids[2]]);
    expect((await stateOf(venueId, hook.id)).failures).toBe(0);
  });

  it("keeps a failing endpoint from blocking a healthy one", async () => {
    const { receiver, policy, deps } = setup();
    const venueId = await seedVenue();
    const failing = await register(venueId, "https://a.example/hook", policy);
    const healthy = await register(venueId, "https://b.example/hook", policy);
    const ids = await book(venueId, 3);
    receiver.respond = (r) => (r.url.href === failing.url ? 500 : 200);

    await runWebhookDeliveries(db, deps);

    expect(receiver.idsFor(failing.url)).toEqual([ids[0]]);
    expect(receiver.idsFor(healthy.url)).toEqual(ids);
  });

  it("keeps a slow endpoint from delaying a healthy one", async () => {
    const { receiver, policy, deps } = setup();
    const venueId = await seedVenue();
    const slow = await register(venueId, "https://a.example/hook", policy);
    const healthy = await register(venueId, "https://b.example/hook", policy);
    const ids = await book(venueId, 3);
    const slowStarted = deferred();
    const healthyDone = deferred();
    receiver.respond = async (r) => {
      if (r.url.href === slow.url) {
        slowStarted.resolve();
        await healthyDone.promise;
      } else {
        await slowStarted.promise;
        if (r.eventId === ids[2]) healthyDone.resolve();
      }
      return 200;
    };

    await runWebhookDeliveries(db, deps);

    expect(receiver.idsFor(healthy.url)).toEqual(ids);
    expect(receiver.idsFor(slow.url)).toEqual(ids);
  });

  it("holds back events younger than the settle window", async () => {
    const { receiver, clock, policy, deps } = setup();
    const venueId = await seedVenue();
    const hook = await register(venueId, "https://a.example/hook", policy);
    const ids = await book(venueId);
    clock.current = new Date();

    await runWebhookDeliveries(db, deps);
    expect(receiver.requests).toHaveLength(0);

    clock.advance(5_000);
    await runWebhookDeliveries(db, deps);
    expect(receiver.idsFor(hook.url)).toEqual(ids);
  });

  it("gives a new endpoint no historical events", async () => {
    const { receiver, policy, deps } = setup();
    const venueId = await seedVenue();
    const before = await book(venueId, 2);
    const hook = await register(venueId, "https://a.example/hook", policy);
    const after = (await book(venueId, 1)).filter((id) => !before.includes(id));

    await runWebhookDeliveries(db, deps);

    expect(receiver.idsFor(hook.url)).toEqual(after);
  });

  it("jumps a cursor below the retention watermark and records the drop", async () => {
    const { receiver, policy, deps } = setup();
    const venueId = await seedVenue();
    const hook = await register(venueId, "https://a.example/hook", policy);
    const pruned = await book(venueId, 2);
    await pruneEvents(db, venueId, new Date(Date.now() + 86_400_000));
    const fresh = (await book(venueId, 1)).filter((id) => !pruned.includes(id));

    await runWebhookDeliveries(db, deps);

    expect(receiver.idsFor(hook.url)).toEqual(fresh);
    const state = await stateOf(venueId, hook.id);
    expect(state.failures).toBe(0);
    expect(state.lastError).toContain(`up to ${pruned[1]} expired`);
  });
});

describe("C128 a venue's numbers in its deliveries", () => {
  it("sends each of two venues writing in turn the ids 1 to n, and names the venue's number in lastError", async () => {
    const { receiver, policy, deps } = setup();
    const first = await seedVenue();
    const second = await seedVenue();
    const hookA = await register(first, "https://a.example/hook", policy);
    const hookB = await register(second, "https://b.example/hook", policy);
    receiver.respond = (r) => (r.url.href === hookB.url && r.eventId === "2" ? 500 : 200);
    for (let i = 0; i < 3; i++) {
      await book(first);
      await book(second);
    }

    await runWebhookDeliveries(db, deps);

    expect(receiver.idsFor(hookA.url)).toEqual(["1", "2", "3"]);
    expect(receiver.requests.filter((r) => r.url.href === hookA.url).map((r) => r.payload.id)).toEqual(["1", "2", "3"]);
    expect(receiver.idsFor(hookB.url)).toEqual(["1", "2"]);
    expect((await stateOf(second, hookB.id)).lastError).toBe("event 2: HTTP 500");
  });

  it("starts a new endpoint after the venue's last number, also when retention pruned every event", async () => {
    const { receiver, policy, deps } = setup();
    const venueId = await seedVenue();
    await book(venueId, 2);
    await pruneEvents(db, venueId, new Date(Date.now() + 86_400_000));
    const hook = await register(venueId, "https://a.example/hook", policy);
    await book(venueId, 1);

    await runWebhookDeliveries(db, deps);

    expect(receiver.idsFor(hook.url)).toEqual(["3"]);
  });
});

describe("webhook claims across workers", () => {
  it("delivers each event exactly once when two workers run at the same time", async () => {
    const { receiver, policy, deps } = setup();
    const venueId = await seedVenue();
    const urls = ["https://a.example/hook", "https://b.example/hook", "https://c.example/hook"];
    for (const url of urls) await register(venueId, url, policy);
    const ids = await book(venueId, 5);

    await Promise.all([
      runWebhookDeliveries(db, { ...deps, concurrency: 2 }),
      runWebhookDeliveries(db, { ...deps, concurrency: 2 }),
    ]);

    for (const url of urls) expect(receiver.idsFor(url)).toEqual(ids);
  });

  it("skips an endpoint another worker holds until that worker finishes", async () => {
    const { receiver, policy, deps } = setup();
    const venueId = await seedVenue();
    const hook = await register(venueId, "https://a.example/hook", policy);
    const ids = await book(venueId, 2);
    const release = deferred();
    const holding = deferred();
    receiver.respond = async () => {
      holding.resolve();
      await release.promise;
      return 200;
    };

    const first = runWebhookDeliveries(db, deps);
    await holding.promise;
    await runWebhookDeliveries(db, deps);
    expect(receiver.requests).toHaveLength(1);

    release.resolve();
    await first;
    await runWebhookDeliveries(db, deps);
    expect(receiver.idsFor(hook.url)).toEqual(ids);
  });
});

// `where id in (select … limit 1 for update skip locked)` claims every due endpoint when PostgreSQL runs the subquery
// once per row. It does so with default settings when the statistics of the table say one row and it has more. These
// settings bring that plan out every time, on the connections of one pool and nowhere else.
const PER_ROW_PLAN = ["material", "hashjoin", "mergejoin", "hashagg", "sort"].map((name) => `-c enable_${name}=off`).join(" ");
// Switching plans off inflates the estimated cost, which would have PostgreSQL compile every statement.
const perRowPool = new Pool({ connectionString: process.env.DATABASE_URL, options: `${PER_ROW_PLAN} -c jit=off` });
const perRowDb = drizzle(perRowPool, { schema });

/** How many endpoints the `in` form claims on that pool, undone afterwards. One means the plan is no longer the bad one. */
async function claimedByListForm(): Promise<number> {
  const client = await perRowPool.connect();
  try {
    await client.query("begin");
    const { rowCount } = await client.query(
      `update webhook_endpoints set next_attempt_at = now() + interval '5 minutes' where id in (
         select id from webhook_endpoints where enabled = true and next_attempt_at <= now()
         order by next_attempt_at asc limit 1 for update skip locked)`,
    );
    return rowCount ?? 0;
  } finally {
    await client.query("rollback");
    client.release();
  }
}

describe.each([
  { plan: "the plan PostgreSQL picks", on: db, perRow: false },
  { plan: "a plan that runs a subquery once per row", on: perRowDb, perRow: true },
])("webhook claims under $plan", ({ on, perRow }) => {
  // A fresh table keeps its rows in the order they were added, which decides how many the `in` form claims.
  beforeEach(async () => {
    await db.execute(sql`TRUNCATE TABLE webhook_endpoints`);
  });

  /** Endpoints of new venues, due in the order they are returned, each with the events it has to receive. */
  async function dueEndpoints(venueCount: number, perVenue: number, eventCount: number, policy: TargetPolicy) {
    const due: { id: string; url: string; events: string[] }[] = [];
    for (let v = 0; v < venueCount; v++) {
      const venueId = await seedVenue();
      const hooks = [];
      for (let i = 0; i < perVenue; i++) hooks.push(await register(venueId, `https://a.example/${venueId}/${i}`, policy));
      const events = await book(venueId, eventCount);
      due.push(...hooks.map(({ id, url }) => ({ id, url, events })));
    }
    if (perRow) expect(await claimedByListForm(), "PER_ROW_PLAN no longer brings out the plan this test is about").toBe(due.length);
    return due;
  }

  const setAside = (now: Date) =>
    db.select({ url: webhookEndpoints.url }).from(webhookEndpoints).where(gt(webhookEndpoints.nextAttemptAt, now)).orderBy(asc(webhookEndpoints.url));

  it("sets aside only the endpoint it visits, the longest due first, and passes over a disabled one", async () => {
    const { receiver, clock, policy, deps } = setup();
    const [disabled, ...due] = await dueEndpoints(1, 5, 1, policy);
    await db.update(webhookEndpoints).set({ enabled: false }).where(eq(webhookEndpoints.id, disabled.id));
    const asideDuringVisit: string[][] = [];
    receiver.respond = async () => {
      asideDuringVisit.push((await setAside(clock.now())).map((e) => e.url));
      return 200;
    };

    await runWebhookDeliveries(on, { ...deps, concurrency: 1 });

    expect(asideDuringVisit).toEqual(due.map((e) => [e.url]));
    expect(receiver.requests.map((r) => r.url.href)).toEqual(due.map((e) => e.url));
  });

  it("sends each event once from passes that run at the same time, and leaves no endpoint set aside", async () => {
    const { receiver, clock, policy, deps } = setup();
    const due = await dueEndpoints(2, 5, 3, policy);

    await Promise.all(Array.from({ length: 4 }, () => runWebhookDeliveries(on, deps)));

    expect(Object.fromEntries(due.map((e) => [e.url, receiver.idsFor(e.url)]))).toEqual(
      Object.fromEntries(due.map((e) => [e.url, e.events])),
    );
    expect(await setAside(clock.now())).toEqual([]);
  });
});

describe("webhook batch budget and overlapping passes", () => {
  it("stops a slow batch after its time budget and resumes from the cursor on the next visit", async () => {
    const { receiver, clock, policy, deps } = setup();
    const venueId = await seedVenue();
    const hook = await register(venueId, "https://a.example/hook", policy);
    const ids = await book(venueId, 5);
    receiver.respond = () => {
      clock.advance(4_000);
      return 200;
    };

    await runWebhookDeliveries(db, deps);
    expect(receiver.idsFor(hook.url)).toEqual(ids.slice(0, 3));
    const state = await stateOf(venueId, hook.id);
    expect(state.failures).toBe(0);
    expect(state.lastError).toBeNull();
    expect(state.nextAttemptAt).toBe(clock.current.toISOString());

    await runWebhookDeliveries(db, deps);
    expect(receiver.idsFor(hook.url)).toEqual(ids);
  });

  it("keeps delivering another venue's events while one venue's receiver hangs", async () => {
    const { receiver, policy, deps } = setup();
    const lanes = { max: 8, active: 0 };
    const tickDeps: DeliveryDeps = { ...deps, lanes };
    // As index.ts does: every tick starts a pass without waiting for the previous one.
    const tick = () => runWebhookDeliveries(db, tickDeps);
    const venueA = await seedVenue();
    const venueB = await seedVenue();
    const slow = await register(venueA, "https://a.example/hook", policy);
    const fast = await register(venueB, "https://b.example/hook", policy);
    const idsA = await book(venueA, 3);
    const release = deferred();
    const holding = deferred();
    receiver.respond = async (r) => {
      if (r.url.href === slow.url) {
        holding.resolve();
        await release.promise;
      }
      return 200;
    };

    const firstB = await book(venueB, 2);
    const first = tick();
    await holding.promise;
    await waitUntil(async () => receiver.idsFor(fast.url).length === firstB.length, "venue B's first events");

    const allB = await book(venueB, 2);
    await tick();
    expect(receiver.idsFor(fast.url)).toEqual(allB);
    const moreB = await book(venueB, 1);
    await tick();
    expect(receiver.idsFor(fast.url)).toEqual(moreB);
    expect(receiver.idsFor(slow.url)).toEqual([idsA[0]]);
    expect(lanes.active).toBe(1);

    release.resolve();
    await first;
    await tick();
    expect(receiver.idsFor(slow.url)).toEqual(idsA);
    expect(lanes.active).toBe(0);
  });

  it("keeps two lanes for endpoints that are not slow", async () => {
    const { receiver, clock, policy, deps } = setup();
    const lanes = { max: 3, active: 0 } as LanePool;
    const tickDeps: DeliveryDeps = { ...deps, lanes };
    const venueA = await seedVenue();
    const venueB = await seedVenue();
    const venueC = await seedVenue();
    const slowA = await register(venueA, "https://a.example/hook", policy);
    const slowC = await register(venueC, "https://c.example/hook", policy);
    const fast = await register(venueB, "https://b.example/hook", policy);
    // A first visit that takes longer than the threshold marks each slow one.
    receiver.respond = (r) => {
      if (r.url.href !== fast.url) clock.advance(4_000);
      return 200;
    };
    await book(venueA, 1);
    await runWebhookDeliveries(db, { ...tickDeps, concurrency: 1 });
    await book(venueC, 1);
    await runWebhookDeliveries(db, { ...tickDeps, concurrency: 1 });
    expect([...lanes.slow!].sort()).toEqual([slowA.id, slowC.id].sort());
    // An idle visit does not clear the mark.
    await runWebhookDeliveries(db, tickDeps);
    expect(lanes.slow!.size).toBe(2);

    // max 3 keeps 2 free, so one lane at most is on a slow endpoint.
    const release = deferred();
    const holding = deferred();
    receiver.respond = async (r) => {
      if (r.url.href !== fast.url) {
        holding.resolve();
        await release.promise;
      }
      return 200;
    };
    await book(venueA, 1);
    await book(venueC, 1);
    const before = receiver.requests.length;
    const first = runWebhookDeliveries(db, tickDeps);
    await holding.promise;
    const idsB = await book(venueB, 1);
    await runWebhookDeliveries(db, tickDeps);
    expect(receiver.idsFor(fast.url)).toEqual(idsB);
    expect(receiver.requests.slice(before).filter((r) => r.url.href !== fast.url)).toHaveLength(1);
    expect(lanes.slowActive).toBe(1);

    release.resolve();
    await first;
    await runWebhookDeliveries(db, tickDeps);
    // Quick answers clear the mark.
    expect(lanes.slow!.size).toBe(0);
    expect(lanes.slowActive).toBe(0);
    expect(lanes.active).toBe(0);
  });

  it("gives up on a DNS lookup that never answers, so it cannot hold a lane", async () => {
    const { receiver, policy, deps } = setup();
    const lanes = { max: 1, active: 0 };
    const venueA = await seedVenue();
    const venueB = await seedVenue();
    const hanging = await register(venueA, "https://a.example/hook", policy);
    const fast = await register(venueB, "https://b.example/hook", policy);
    await book(venueA, 1);
    const idsB = await book(venueB, 1);
    const resolveHost = (host: string) =>
      host === "a.example" ? new Promise<ResolvedAddress[]>(() => {}) : policy.resolveHost(host);
    const tickDeps: DeliveryDeps = { ...deps, resolveHost, resolveTimeoutMs: 50, lanes };
    await db.update(webhookEndpoints).set({ nextAttemptAt: new Date(0) }).where(eq(webhookEndpoints.id, hanging.id));

    await runWebhookDeliveries(db, tickDeps);

    expect(lanes.active).toBe(0);
    expect(receiver.idsFor(hanging.url)).toEqual([]);
    expect(receiver.idsFor(fast.url)).toEqual(idsB);
    const state = await stateOf(venueA, hanging.id);
    expect(state.failures).toBe(1);
    expect(state.lastError).toContain("cannot resolve a.example");
  });

  it("never sends to one endpoint from two overlapping passes at once", async () => {
    const { receiver, policy, deps } = setup();
    const tickDeps: DeliveryDeps = { ...deps, lanes: { max: 8, active: 0 } };
    const venueId = await seedVenue();
    const hook = await register(venueId, "https://a.example/hook", policy);
    const ids = await book(venueId, 3);
    let inFlight = 0;
    let maxInFlight = 0;
    const release = deferred();
    receiver.respond = async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await release.promise;
      inFlight -= 1;
      return 200;
    };

    const passes = [runWebhookDeliveries(db, tickDeps)];
    await waitUntil(async () => receiver.requests.length === 1, "the first send");
    for (let i = 0; i < 3; i++) passes.push(runWebhookDeliveries(db, tickDeps));
    await Promise.all(passes.slice(1));
    release.resolve();
    await Promise.all(passes);
    for (let i = 0; i < 2; i++) await runWebhookDeliveries(db, tickDeps);

    expect(maxInFlight).toBe(1);
    expect(receiver.idsFor(hook.url)).toEqual(ids);
  });

  it("starts no lanes beyond the shared cap", async () => {
    const { receiver, policy, deps } = setup();
    const lanes = { max: 1, active: 0 };
    const tickDeps: DeliveryDeps = { ...deps, lanes };
    const venueA = await seedVenue();
    const venueB = await seedVenue();
    const slow = await register(venueA, "https://a.example/hook", policy);
    const fast = await register(venueB, "https://b.example/hook", policy);
    await book(venueA, 1);
    const idsB = await book(venueB, 1);
    const release = deferred();
    const holding = deferred();
    receiver.respond = async (r) => {
      if (r.url.href === slow.url) {
        holding.resolve();
        await release.promise;
      }
      return 200;
    };
    await db.update(webhookEndpoints).set({ nextAttemptAt: new Date(0) }).where(eq(webhookEndpoints.id, slow.id));

    const first = runWebhookDeliveries(db, tickDeps);
    await holding.promise;
    await runWebhookDeliveries(db, tickDeps);
    expect(receiver.idsFor(fast.url)).toEqual([]);

    release.resolve();
    await first;
    expect(lanes.active).toBe(0);
    expect(receiver.idsFor(fast.url)).toEqual(idsB);
  });
});

describe("webhook delivery beside a slow erasure", () => {
  beforeAll(installParkTrigger);
  afterAll(dropParkTrigger);

  it("delivers every event when bookings of the venue commit while its erasure is still open", async () => {
    const { receiver, policy, deps } = setup();
    const venueId = await seedVenue();
    const ERASED = 20;
    for (let i = 0; i < ERASED; i++) {
      const res = await createReservation(
        db,
        venueId,
        {
          date: `2028-01-${String(i + 1).padStart(2, "0")}`,
          time: "20:00",
          durationMinutes: 120,
          partySize: 2,
          tableIds: ["1"],
          ownerPrincipal: "eraser",
          guestName: "Eva",
          guestContact: `eva${i}@example.com`,
        },
        `wh-erase-seed-${i}`,
      );
      if (!res.ok) throw new Error(`seed failed: ${res.code}`);
    }
    const before = new Set((await getEvents(db, venueId, 0, 1000)).map((e) => e.id));
    const hook = await register(venueId, "https://a.example/hook", policy);

    // The erasure stops between its event insert and its commit, as a long one does.
    const hold = await holdPark();
    const erasure = erase(db, venueId, undefined, "eraser", "", { channel: "api", actor: PARK });
    await waitUntil(async () => (await parked()) === 1, "the erasure to park");
    const bookings = book(venueId, 3);
    await settlesOrBlocks(bookings, 1);
    await runWebhookDeliveries(db, deps);
    await runWebhookDeliveries(db, deps);
    await hold.release();
    expect((await erasure).erasedReservations).toBe(ERASED);
    await bookings;
    for (let i = 0; i < 3; i++) await runWebhookDeliveries(db, deps);

    const written = (await getEvents(db, venueId, 0, 1000)).filter((e) => !before.has(e.id));
    expect(written.filter((e) => e.type === "erased")).toHaveLength(ERASED);
    expect(receiver.idsFor(hook.url)).toEqual(written.map((e) => String(e.id)));
  });
});

describe("webhook SSRF protection", () => {
  const blocked = [
    "127.0.0.1",
    "127.10.0.1",
    "10.1.2.3",
    "172.16.5.4",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "100.127.255.255",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "[::1]",
    "[::]",
    "[fc00::1]",
    "[fd12:3456::1]",
    "[fe80::1]",
    "[ff02::1]",
    "[::ffff:127.0.0.1]",
    "[::ffff:10.0.0.1]",
    "[::ffff:172.16.0.1]",
    "[::ffff:192.168.0.1]",
    "[::ffff:169.254.169.254]",
    "[::ffff:100.64.0.1]",
    "[::ffff:0.0.0.0]",
    "[0:0:0:0:0:ffff:7f00:1]",
    "[64:ff9b::a9fe:a9fe]",
    // The rest of the IANA special-purpose ranges that are not globally reachable.
    "192.0.0.1",
    "192.0.0.170",
    "192.0.2.1",
    "192.88.99.1",
    "198.18.0.1",
    "198.19.255.255",
    "198.51.100.1",
    "203.0.113.1",
    "[::ffff:198.18.0.1]",
    "[64:ff9b::c000:1]",
    "[64:ff9b:1::a00:1]",
    "[64:ff9b:1:ffff::1]",
    "[100::1]",
    "[100:0:0:1::1]",
    "[2001::1]",
    "[2001:0:4136:e378:8000:63bf:3fff:fdd2]",
    "[2001:2::1]",
    "[2001:10::1]",
    "[2001:db8::1]",
    "[2002::1]",
    "[2002:7f00:1::1]",
    "[2002:a9fe:a9fe::1]",
    "[3fff::1]",
    "[5f00::1]",
    "[fec0::1]",
  ];

  it.each(blocked)("rejects https://%s", async (host) => {
    const { policy } = setup();
    const venueId = await seedVenue();
    const result = await createWebhook(db, venueId, `https://${host}/hook`, policy);
    expect(result).toEqual({ ok: false, code: "webhook_url_rejected" });
  });

  it.each([
    PUBLIC_V4,
    "172.32.0.1",
    "100.128.0.1",
    "192.0.1.1",
    "192.0.3.1",
    "198.17.255.255",
    "198.20.0.1",
    `[${PUBLIC_V6}]`,
    "[64:ff9b::5db8:d70e]",
    "[2001:4860:4860::8888]",
  ])("accepts https://%s", async (host) => {
    const { policy } = setup();
    const venueId = await seedVenue();
    const result = await createWebhook(db, venueId, `https://${host}/hook`, policy);
    expect(result.ok).toBe(true);
  });

  it("rejects a host name that resolves to a private address, even alongside a public one", async () => {
    const { dns, policy } = setup();
    const venueId = await seedVenue();
    dns.set("internal.example", "10.0.0.5");
    dns.set("mixed.example", PUBLIC_V4, "fd00::5");

    for (const host of ["internal.example", "mixed.example", "missing.example"]) {
      const result = await createWebhook(db, venueId, `https://${host}/hook`, policy);
      expect(result).toEqual({ ok: false, code: "webhook_url_rejected" });
    }
  });

  it("rejects http and URLs with credentials", async () => {
    const { policy } = setup();
    const venueId = await seedVenue();
    for (const url of [
      `http://${PUBLIC_V4}/hook`,
      `ftp://${PUBLIC_V4}/hook`,
      `https://user:pass@${PUBLIC_V4}/hook`,
      `https://user@${PUBLIC_V4}/hook`,
      "not a url",
    ]) {
      expect(await createWebhook(db, venueId, url, policy)).toEqual({ ok: false, code: "webhook_url_rejected" });
    }
  });

  it("allows http and private addresses only under the insecure flag", async () => {
    const { policy } = setup();
    const venueId = await seedVenue();
    const insecure = { ...policy, allowInsecure: true };
    expect((await createWebhook(db, venueId, "http://127.0.0.1:9/hook", insecure)).ok).toBe(true);
    expect(await createWebhook(db, venueId, "https://u:p@127.0.0.1/hook", insecure)).toEqual({
      ok: false,
      code: "webhook_url_rejected",
    });
  });

  it("connects to the address it validated", async () => {
    const { receiver, policy, deps } = setup();
    const venueId = await seedVenue();
    await register(venueId, "https://a.example/hook", policy);
    await book(venueId);

    await runWebhookDeliveries(db, deps);

    expect(receiver.requests[0].address).toEqual({ address: PUBLIC_V4, family: 4 });
  });

  it("refuses to deliver when DNS rebinds to a private address after registration", async () => {
    const { dns, receiver, policy, deps } = setup();
    const venueId = await seedVenue();
    dns.set("rebind.example", PUBLIC_V4);
    const hook = await register(venueId, "https://rebind.example/hook", policy);
    await book(venueId);
    dns.set("rebind.example", "169.254.169.254");

    await runWebhookDeliveries(db, deps);

    expect(receiver.requests).toHaveLength(0);
    const state = await stateOf(venueId, hook.id);
    expect(state.failures).toBe(1);
    expect(state.lastError).toContain("blocked address");
  });
});

describe("webhook admin API", () => {
  async function venueWithKey(role: "read" | "write" = "write") {
    const venueId = await seedVenue();
    const key = `key-${venueId}-${role}`;
    await addKey(db, key, `principal-${venueId}`, [venueId], role);
    return { venueId, key };
  }

  function call(venueId: string, key: string, method: string, path = "", body?: unknown) {
    return app.request(`/v1/venues/${venueId}/webhooks${path}`, {
      method,
      headers: { apikey: key, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  it("returns the secret only in the create response", async () => {
    const { venueId, key } = await venueWithKey();
    const created = await call(venueId, key, "POST", "", { url: `https://${PUBLIC_V4}/hook` });
    expect(created.status).toBe(201);
    const body = await created.json();
    expect(body).toEqual({ id: expect.any(String), url: `https://${PUBLIC_V4}/hook`, enabled: true, secret: expect.any(String) });
    expect(Buffer.from(body.secret, "base64url")).toHaveLength(32);

    const listed = await call(venueId, key, "GET");
    const text = await listed.text();
    expect(text).not.toContain(body.secret);
    expect(JSON.parse(text)).toEqual({
      webhooks: [
        {
          id: body.id,
          url: `https://${PUBLIC_V4}/hook`,
          enabled: true,
          failures: 0,
          lastError: null,
          nextAttemptAt: expect.any(String),
          creatorDepartedAt: null,
        },
      ],
    });
  });

  it("rejects a non-https URL and a host that resolves to loopback", async () => {
    const { venueId, key } = await venueWithKey();
    for (const url of [`http://${PUBLIC_V4}/hook`, "https://localhost/hook"]) {
      const res = await call(venueId, key, "POST", "", { url });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ code: "webhook_url_rejected", message: "webhook_url_rejected", retryable: false });
    }
    expect((await call(venueId, key, "POST", "", {})).status).toBe(400);
  });

  it("caps a venue at 5 endpoints", async () => {
    const { venueId, key } = await venueWithKey();
    for (let i = 0; i < 5; i++) {
      const res = await call(venueId, key, "POST", "", { url: `https://${PUBLIC_V4}/hook/${i}` });
      expect(res.status).toBe(201);
    }
    const sixth = await call(venueId, key, "POST", "", { url: `https://${PUBLIC_V4}/hook/5` });
    expect(sixth.status).toBe(409);
    expect((await sixth.json()).code).toBe("webhook_limit_reached");
  });

  it("isolates webhooks per venue", async () => {
    const a = await venueWithKey();
    const b = await venueWithKey();
    const created = await (await call(a.venueId, a.key, "POST", "", { url: `https://${PUBLIC_V4}/hook` })).json();

    const crossDelete = await call(b.venueId, b.key, "DELETE", `/${created.id}`);
    const unknownDelete = await call(b.venueId, b.key, "DELETE", "/no-such-webhook");
    expect(crossDelete.status).toBe(404);
    expect(await crossDelete.json()).toEqual(await unknownDelete.json());
    expect(await (await call(b.venueId, b.key, "GET")).json()).toEqual({ webhooks: [] });

    const crossVenue = await call(a.venueId, b.key, "GET");
    expect(crossVenue.status).toBe(404);
    expect((await crossVenue.json()).code).toBe("venue_not_found");

    const ownDelete = await call(a.venueId, a.key, "DELETE", `/${created.id}`);
    expect(ownDelete.status).toBe(200);
    expect(await ownDelete.json()).toEqual({ webhooks: [] });
  });

  it("forbids a read key", async () => {
    const { venueId, key } = await venueWithKey("read");
    expect((await call(venueId, key, "GET")).status).toBe(403);
    expect((await call(venueId, key, "POST", "", { url: `https://${PUBLIC_V4}/hook` })).status).toBe(403);
  });
});
