import { createHmac, randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import { and, asc, eq, lte, notInArray, sql } from "drizzle-orm";
import { sandboxWebhooksBlocked } from "../demo/limits";
import { venueSequences, venues, webhookEndpoints } from "../db/schema";
import { getEvents, getEventsWatermark, type Db } from "./reservations";
import {
  checkTarget,
  hostOf,
  resolveHost,
  type ResolvedAddress,
  type ResolveHost,
  type TargetPolicy,
} from "./webhook-target";

export const MAX_WEBHOOKS_PER_VENUE = 5;
const BATCH_SIZE = 50;
const CONCURRENCY = 4;
// Lanes running at once across overlapping passes, so a pass can start while
// an earlier one still waits on a slow receiver without passes piling up.
const MAX_LANES = 8;
// Lanes that only endpoints not known to be slow may use. A cap per venue would
// not do: whoever has several venues has several caps.
const RESERVED_LANES = 2;
// An endpoint is slow when its last visit that had something to send took
// longer than this, DNS lookup included. Healthy receivers answer far sooner.
const SLOW_VISIT_MS = 3_000;
// Most slow endpoints one process remembers. Past it the oldest is forgotten,
// and one visit classifies it again.
const MAX_SLOW_REMEMBERED = 10_000;
const TIMEOUT_MS = 5_000;
// Wall-clock time one visit may spend sending. Past it the lane stops after
// the event in flight and leaves the rest for the endpoint's next visit, so a
// slow but successful receiver holds a lane for seconds, not BATCH_SIZE × TIMEOUT_MS.
const BATCH_BUDGET_MS = 10_000;
// Longest the DNS lookup of a visit may take. The sending is bounded by
// TIMEOUT_MS and BATCH_BUDGET_MS, so the lookup gets the same bound or a
// resolver that never answers would hold a lane for as long as it likes.
const RESOLVE_TIMEOUT_MS = 5_000;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 60 * 60_000;
const LAST_ERROR_MAX = 500;
// A claim is a lease, not a lock. It must outlast the slowest batch
// (BATCH_BUDGET_MS plus one TIMEOUT_MS) so a live worker never loses its
// endpoint mid-batch. A crashed worker's endpoint frees up when it expires.
const LEASE_MS = 5 * 60_000;
// No longer needed for correctness: the events lock (lib/events.ts) makes a
// venue's commit order its id order, so a cursor never passes an id that is
// still to appear. It never covered a long write either, as occurred_at is the
// writer's transaction start. Kept for now: it delays each delivery by up to 2 s
// (documented in webhooks.md, tested in webhooks.test.ts), so removing it is a
// latency change and needs its own contract edit (ADR-0026).
const SETTLE_MS = 2_000;

export type EndpointState = typeof webhookEndpoints.$inferSelect;

export type DeliveryOutcome =
  | { kind: "delivered" }
  | { kind: "failed"; reason: string };

export type WebhookSummary = {
  id: string;
  url: string;
  enabled: boolean;
  failures: number;
  lastError: string | null;
  nextAttemptAt: string;
  creatorDepartedAt: string | null;
};

export type WebhookCreated = { id: string; url: string; enabled: boolean; secret: string };

export type CreateWebhookResult =
  | { ok: true; webhook: WebhookCreated }
  | { ok: false; code: "webhook_url_rejected" | "webhook_limit_reached" | "venue_not_found" };

export type WebhookRequest = {
  url: URL;
  address: ResolvedAddress;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
};

export type WebhookFetch = (request: WebhookRequest) => Promise<{ status: number }>;

// Shared by every pass of one process. `active` counts running lanes, and
// `slowActive` those that are on, or may claim, a slow endpoint. `slow` holds
// the ids of the slow endpoints. Both live in memory only.
export type LanePool = { max: number; active: number; slowActive?: number; slow?: Set<string> };

export type DeliveryDeps = TargetPolicy & {
  fetch: WebhookFetch;
  now: () => Date;
  concurrency?: number;
  batchBudgetMs?: number;
  resolveTimeoutMs?: number;
  lanes?: LanePool;
  /** Aborted when the process is stopping: each lane finishes the delivery it has started and takes no other. */
  stopping?: AbortSignal;
};

type Claim = { endpoint: EndpointState; leaseUntil: Date };

type FeedEvent = Awaited<ReturnType<typeof getEvents>>[number];

export function webhookPolicyFromEnv(env: NodeJS.ProcessEnv = process.env): TargetPolicy {
  return { allowInsecure: env.WEBHOOK_ALLOW_INSECURE === "true", resolveHost };
}

export function webhookDepsFromEnv(env: NodeJS.ProcessEnv = process.env): DeliveryDeps {
  return {
    ...webhookPolicyFromEnv(env),
    fetch: pinnedFetch,
    now: () => new Date(),
    lanes: { max: MAX_LANES, active: 0 },
  };
}

export async function createWebhook(
  db: Db,
  venueId: string,
  rawUrl: string,
  policy: TargetPolicy,
  createdBy: string | null = null,
): Promise<CreateWebhookResult> {
  if (await sandboxWebhooksBlocked(db, venueId)) return { ok: false, code: "webhook_url_rejected" };
  const checked = await checkTarget(rawUrl, policy);
  if (!checked.ok) return { ok: false, code: "webhook_url_rejected" };
  const url = checked.target.url.href;
  const id = randomUUID();
  const secret = randomBytes(32).toString("base64url");

  return db.transaction(async (tx) => {
    // FOR NO KEY UPDATE takes one registration at a time, so the count below holds, and waits for a retention run that
    // is moving the watermark. Not FOR UPDATE: the insert waits for the creator's account row (created_by), which the
    // handover of the owner mark holds while it writes this venue's audit log, and that write's foreign-key check on
    // the venue would wait on us (lib/signup.ts).
    const venue = (
      await tx
        .select({ watermark: venues.eventsWatermark })
        .from(venues)
        .where(eq(venues.id, venueId))
        .for("no key update")
    )[0];
    if (!venue) return { ok: false, code: "venue_not_found" } as const;

    const [{ count }] = await tx
      .select({ count: sql<number>`count(*)`.mapWith(Number) })
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.venueId, venueId));
    if (count >= MAX_WEBHOOKS_PER_VENUE) return { ok: false, code: "webhook_limit_reached" } as const;

    // A new endpoint starts after the venue's last number handed out (ADR-0044). Read only: appendEvents writes it.
    const [counter] = await tx
      .select({ lastValue: venueSequences.lastValue })
      .from(venueSequences)
      .where(and(eq(venueSequences.venueId, venueId), eq(venueSequences.name, "events")));

    await tx.insert(webhookEndpoints).values({
      id,
      venueId,
      url,
      secret,
      lastEventId: Math.max(counter?.lastValue ?? 0, venue.watermark),
      createdBy,
    });
    return { ok: true, webhook: { id, url, enabled: true, secret } } as const;
  });
}

export async function listWebhooks(db: Db, venueId: string): Promise<WebhookSummary[]> {
  const rows = await db
    .select()
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.venueId, venueId))
    .orderBy(asc(webhookEndpoints.createdAt), asc(webhookEndpoints.id));
  return rows.map((r) => ({
    id: r.id,
    url: r.url,
    enabled: r.enabled,
    failures: r.failures,
    lastError: r.lastError,
    nextAttemptAt: r.nextAttemptAt.toISOString(),
    creatorDepartedAt: r.creatorDepartedAt?.toISOString() ?? null,
  }));
}

export async function deleteWebhook(db: Db, venueId: string, id: string): Promise<boolean> {
  const deleted = await db
    .delete(webhookEndpoints)
    .where(and(eq(webhookEndpoints.venueId, venueId), eq(webhookEndpoints.id, id)))
    .returning({ id: webhookEndpoints.id });
  return deleted.length > 0;
}

export function backoffMs(failures: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** (failures - 1), MAX_BACKOFF_MS);
}

export function signatureHeader(secret: string, timestamp: number, body: string): string {
  const v1 = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=${v1}`;
}

// One pass visits each due endpoint at most once. Passes may overlap: the
// lease taken in claimEndpoint keeps two lanes, of one pass or of two, from
// holding the same endpoint, and `deps.lanes` caps the lanes of all passes.
export async function runWebhookDeliveries(db: Db, deps: DeliveryDeps): Promise<void> {
  const pool = deps.lanes;
  const wanted = deps.concurrency ?? CONCURRENCY;
  const count = pool ? Math.min(wanted, Math.max(0, pool.max - pool.active)) : wanted;
  if (pool) pool.active += count;
  const visited = new Set<string>();
  // Visits one due endpoint, and says whether there was one.
  const visit = async (): Promise<boolean> => {
    // Taken before the claim, with no await in between, so two lanes cannot
    // both see the last slow place free.
    const maySlow = !pool || (pool.slowActive ?? 0) < Math.max(1, pool.max - RESERVED_LANES);
    if (pool && maySlow) pool.slowActive = (pool.slowActive ?? 0) + 1;
    let holdsSlowPlace = Boolean(pool) && maySlow;
    const release = () => {
      if (holdsSlowPlace) pool!.slowActive! -= 1;
      holdsSlowPlace = false;
    };
    try {
      const skip = maySlow ? visited : new Set([...visited, ...(pool?.slow ?? [])]);
      const claim = await claimEndpoint(db, deps.now(), skip);
      if (!claim) return false;
      const { id } = claim.endpoint;
      visited.add(id);
      if (!pool?.slow?.has(id)) release();
      const started = deps.now().getTime();
      if (await deliverEndpoint(db, deps, claim)) remember(pool, id, deps.now().getTime() - started > SLOW_VISIT_MS);
      return true;
    } finally {
      release();
    }
  };
  const lane = async () => {
    try {
      while (!deps.stopping?.aborted && (await visit()));
    } finally {
      if (pool) pool.active -= 1;
    }
  };
  await Promise.all(Array.from({ length: count }, lane));
}

function remember(pool: LanePool | undefined, endpointId: string, slow: boolean): void {
  if (!pool) return;
  const known = (pool.slow ??= new Set());
  known.delete(endpointId);
  if (!slow) return;
  known.add(endpointId);
  if (known.size > MAX_SLOW_REMEMBERED) known.delete(known.values().next().value as string);
}

// One statement both picks a due endpoint and pushes next_attempt_at out to
// the lease end. The pick is compared with `=`, not `in`: PostgreSQL runs a
// subquery that stands for one value once per statement, whatever the plan.
// Under `in` some plans run it again for each row, and each run leases one
// more endpoint that no lane visits until its lease ends. SKIP LOCKED lets a
// concurrent claimer pass over the row it is about to lease, and once
// committed the row is no longer due, so no other process picks it up until
// the lease ends. No transaction stays open across the HTTP calls.
async function claimEndpoint(db: Db, now: Date, visited: Set<string>): Promise<Claim | null> {
  const leaseUntil = new Date(now.getTime() + LEASE_MS);
  const due = db
    .select({ id: webhookEndpoints.id })
    .from(webhookEndpoints)
    .where(
      and(
        eq(webhookEndpoints.enabled, true),
        lte(webhookEndpoints.nextAttemptAt, now),
        visited.size > 0 ? notInArray(webhookEndpoints.id, [...visited]) : undefined,
      ),
    )
    .orderBy(asc(webhookEndpoints.nextAttemptAt))
    .limit(1)
    .for("update", { skipLocked: true });
  const [endpoint] = await db
    .update(webhookEndpoints)
    .set({ nextAttemptAt: leaseUntil })
    .where(eq(webhookEndpoints.id, due))
    .returning();
  return endpoint ? { endpoint, leaseUntil } : null;
}

// Says whether the visit had something to send: an idle visit tells nothing about the receiver's speed.
async function deliverEndpoint(db: Db, deps: DeliveryDeps, claim: Claim): Promise<boolean> {
  const { endpoint } = claim;
  // A sandbox sends no webhooks (ADR-0022, decision 8e). Creation is refused, so this only meets an endpoint that
  // reached a sandbox some other way: it is switched off and nothing is posted.
  if (await sandboxWebhooksBlocked(db, endpoint.venueId)) {
    await db.update(webhookEndpoints).set({ enabled: false }).where(eq(webhookEndpoints.id, endpoint.id));
    return false;
  }
  let cursor = endpoint.lastEventId;
  let dropped: string | null = null;
  const watermark = await getEventsWatermark(db, endpoint.venueId);
  if (cursor < watermark) {
    dropped = `events after ${cursor} up to ${watermark} expired before delivery`;
    cursor = watermark;
  }

  const pending = settled(await getEvents(db, endpoint.venueId, cursor, BATCH_SIZE), deps.now());
  let outcome: DeliveryOutcome = { kind: "delivered" };
  let progressed = false;
  if (pending.length > 0) {
    const checked = await checkTarget(endpoint.url, {
      ...deps,
      resolveHost: (host) => withTimeout(deps.resolveHost(host), deps.resolveTimeoutMs ?? RESOLVE_TIMEOUT_MS),
    });
    if (!checked.ok) {
      outcome = { kind: "failed", reason: checked.reason };
    } else {
      const stopAt = deps.now().getTime() + (deps.batchBudgetMs ?? BATCH_BUDGET_MS);
      for (const event of pending) {
        if (progressed && (deps.stopping?.aborted || deps.now().getTime() >= stopAt)) break;
        outcome = await deliverEvent(endpoint, event, checked.target, deps);
        if (outcome.kind === "failed") break;
        cursor = event.id;
        progressed = true;
      }
    }
  }
  await finish(db, claim, cursor, outcome, progressed, dropped, deps.now());
  return pending.length > 0;
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });
  work.catch(() => {});
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

function settled(feed: FeedEvent[], now: Date): FeedEvent[] {
  const cutoff = now.getTime() - SETTLE_MS;
  const firstUnsettled = feed.findIndex((e) => Date.parse(e.occurredAt) > cutoff);
  return firstUnsettled === -1 ? feed : feed.slice(0, firstUnsettled);
}

async function deliverEvent(
  endpoint: EndpointState,
  event: FeedEvent,
  target: { url: URL; address: ResolvedAddress },
  deps: DeliveryDeps,
): Promise<DeliveryOutcome> {
  const id = String(event.id);
  const body = JSON.stringify({
    id,
    venueId: endpoint.venueId,
    type: event.type,
    reservationId: event.reservationId,
    version: event.version,
    occurredAt: event.occurredAt,
    tombstoneHash: event.tombstoneHash,
    changed: event.changed,
  });
  const timestamp = Math.floor(deps.now().getTime() / 1000);
  try {
    const { status } = await deps.fetch({
      url: target.url,
      address: target.address,
      headers: {
        "content-type": "application/json",
        "user-agent": "OpenCovers-Webhooks/1",
        "opencovers-event-id": id,
        "opencovers-signature": signatureHeader(endpoint.secret, timestamp, body),
      },
      body,
      timeoutMs: TIMEOUT_MS,
    });
    if (status >= 200 && status < 300) return { kind: "delivered" };
    return { kind: "failed", reason: `event ${id}: HTTP ${status}` };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { kind: "failed", reason: `event ${id}: ${message}` };
  }
}

// The update only lands while next_attempt_at still equals our lease end. If
// the lease expired and another worker re-claimed the endpoint, this worker's
// stale result is discarded instead of rewinding or double-advancing the cursor.
async function finish(
  db: Db,
  claim: Claim,
  cursor: number,
  outcome: DeliveryOutcome,
  progressed: boolean,
  dropped: string | null,
  now: Date,
): Promise<void> {
  const { endpoint, leaseUntil } = claim;
  const fields =
    outcome.kind === "delivered"
      ? {
          lastEventId: cursor,
          failures: 0,
          nextAttemptAt: now,
          ...(dropped ? { lastError: dropped } : {}),
        }
      : failedFields(endpoint, cursor, outcome.reason, progressed, dropped, now);
  await db
    .update(webhookEndpoints)
    .set(fields)
    .where(and(eq(webhookEndpoints.id, endpoint.id), eq(webhookEndpoints.nextAttemptAt, leaseUntil)));
}

function failedFields(
  endpoint: EndpointState,
  cursor: number,
  reason: string,
  progressed: boolean,
  dropped: string | null,
  now: Date,
) {
  const failures = (progressed ? 0 : endpoint.failures) + 1;
  const message = dropped ? `${dropped}; ${reason}` : reason;
  return {
    lastEventId: cursor,
    failures,
    lastError: message.slice(0, LAST_ERROR_MAX),
    nextAttemptAt: new Date(now.getTime() + backoffMs(failures)),
  };
}

export const pinnedFetch: WebhookFetch = ({ url, address, headers, body, timeoutMs }) =>
  new Promise((resolve, reject) => {
    const pinned: LookupFunction = (_hostname, options, callback) => {
      if (options.all) {
        callback(null, [{ address: address.address, family: address.family }]);
      } else {
        callback(null, address.address, address.family);
      }
    };
    const transport = url.protocol === "https:" ? https : http;
    const request = transport.request(
      {
        hostname: hostOf(url),
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method: "POST",
        headers: { ...headers, "content-length": String(Buffer.byteLength(body)) },
        lookup: pinned,
        agent: false,
      },
      (response) => {
        clearTimeout(timer);
        resolve({ status: response.statusCode ?? 0 });
        response.destroy();
      },
    );
    const timer = setTimeout(() => {
      request.destroy(new Error(`timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    request.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    request.end(body);
  });
