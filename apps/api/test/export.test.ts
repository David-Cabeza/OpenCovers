// ADR-0047: the export route (C137, C138, C140), its time limits and the operator command `venue:export`.
import { spawn } from "node:child_process";
import { sql } from "drizzle-orm";
import type { PoolClient } from "pg";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { demoSandboxes, membershipAudit, reservations, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { auth } from "../src/lib/auth";
import { exportConcurrencyFromEnv, startVenueExport } from "../src/lib/export";
import { addMembership } from "../src/lib/memberships";

const API = new URL("..", import.meta.url).pathname;
const TRUSTED = "http://localhost:5173";
let counter = 0;

async function session(venues: Record<string, "read" | "write" | "admin">) {
  const email = `export-${++counter}@example.com`;
  const res = await auth.api.signUpEmail({ body: { name: `Staff ${counter}`, email, password: "password123" }, asResponse: true });
  const { user } = (await res.clone().json()) as { user: { id: string } };
  for (const [venue, role] of Object.entries(venues)) await addMembership(db, user.id, venue, role);
  return { cookie: res.headers.get("set-cookie")!, userId: user.id, email };
}

function post(venue: string, headers: Record<string, string>, body?: string) {
  return app.request(`/v1/venues/${venue}/export`, {
    method: "POST",
    headers: { origin: TRUSTED, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    body,
  });
}

const audits = async (venue: string) =>
  (await db.select().from(membershipAudit).where(sql`${membershipAudit.venueId} = ${venue}`)).filter((e) => e.action === "venue_exported");

const RES_START = new Date("2027-02-01T20:00:00Z");
async function reservation(venueId: string, id: string, extra: Partial<typeof reservations.$inferInsert> = {}) {
  await db.insert(reservations).values({
    id, venueId, date: "2027-02-01", startsAt: RES_START, endsAt: new Date(RES_START.getTime() + 7_200_000), partySize: 2, status: "booked", ...extra,
  });
}

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE TABLE idempotency_keys, account, session, verification, "user", venue_memberships, api_keys, grants, membership_audit, venue_sequences, reservations, venues RESTART IDENTITY CASCADE`);
  for (const id of ["ex-a", "ex-b", "ex-c"]) await db.insert(venues).values({ id, name: `Venue ${id}`, timezone: "Europe/Madrid" });
});

describe("the route (C137)", () => {
  it("answers one JSON document with the headers, its own audit entry and counts that match", async () => {
    const admin = await session({ "ex-a": "admin" });
    await reservation("ex-a", "r-1", { guestName: "Marisol Ybarra", dietary: { allergens: ["peanuts"], diets: [], note: "grave" } as never });
    const res = await post("ex-a", { cookie: admin.cookie }, "{}");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="opencovers-ex-a-\d{8}T\d{6}Z\.json"$/);
    const doc = (await res.json()) as any;
    expect(doc).toMatchObject({ format: "opencovers-venue-export", formatVersion: 1, contractVersion: "0.15.0", venueId: "ex-a", exportedBy: admin.userId, containsHealthData: true, complete: true });
    expect(Object.keys(doc).slice(-3)).toEqual(["blocked", "counts", "complete"]);
    expect(doc.reservations).toHaveLength(1);
    expect(doc.reservations[0].dietary.note).toBe("grave");
    for (const [section, n] of Object.entries(doc.counts)) expect(doc[section]).toHaveLength(n as number);
    expect(doc.audit).toEqual([expect.objectContaining({ id: doc.auditEntryId, action: "venue_exported", actorUserId: admin.userId })]);
    const read = (await (await app.request("/v1/venues/ex-a/audit", { headers: { cookie: admin.cookie } })).json()) as any;
    expect(read.entries[0]).toMatchObject({ id: doc.auditEntryId, action: "venue_exported", actorUserId: admin.userId, targetUserId: null, invitationId: null, role: null });
    // An empty body works too, and each export writes its own entry.
    const empty = await post("ex-a", { cookie: admin.cookie });
    expect(empty.status).toBe(200);
    expect(JSON.parse(await empty.text()).complete).toBe(true);
    expect(await audits("ex-a")).toHaveLength(2);
  });

  it("refuses a body field with invalid_request and writes nothing", async () => {
    const admin = await session({ "ex-a": "admin" });
    const res = await post("ex-a", { cookie: admin.cookie }, JSON.stringify({ omitDietary: true }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).code).toBe("invalid_request");
    expect(await audits("ex-a")).toHaveLength(0);
  });

  it("reads every section from one snapshot", async () => {
    await reservation("ex-a", "r-before");
    const started = await startVenueExport(db, "ex-a", null, { log: () => undefined });
    if (!started.ok) throw new Error("not started");
    let text = (await started.run.chunks.next()).value as string;
    // Written after the snapshot opened: the export never sees it, nor its change of the older row.
    await reservation("ex-a", "r-after");
    await db.update(reservations).set({ partySize: 9 }).where(sql`${reservations.id} = 'r-before'`);
    for await (const chunk of started.run.chunks) text += chunk;
    const doc = JSON.parse(text);
    expect(doc.reservations.map((r: any) => [r.id, r.partySize])).toEqual([["r-before", 2]]);
    expect(await started.run.done).toEqual({ complete: true });
  });
});

describe("who may export (C138)", () => {
  it("takes only the staff session of a venue admin, and a refusal writes no entry", async () => {
    await addKey(db, "admin-key-ex-a", "integration", ["ex-a"], "admin");
    await addKey(db, "star-key", "operator", ["*"], "admin");
    await addKey(db, "write-key-ex-a", "integration", ["ex-a"], "write");
    for (const key of ["admin-key-ex-a", "star-key", "write-key-ex-a"]) {
      const res = await post("ex-a", { apikey: key }, "{}");
      expect(res.status, key).toBe(403);
      expect(((await res.json()) as any).code).toBe("forbidden");
    }
    for (const role of ["read", "write"] as const) {
      expect((await post("ex-a", { cookie: (await session({ "ex-a": role })).cookie }, "{}")).status, role).toBe(403);
    }
    const other = await session({ "ex-b": "admin" });
    const outside = await post("ex-a", { cookie: other.cookie }, "{}");
    expect(outside.status).toBe(404);
    expect(((await outside.json()) as any).code).toBe("venue_not_found");
    expect((await post("ex-a", {}, "{}")).status).toBe(401);
    const admin = await session({ "ex-a": "admin", "ex-b": "read" });
    expect((await post("ex-a", { cookie: admin.cookie, origin: "https://evil.example" }, "{}")).status).toBe(403);
    expect((await app.request("/v1/venues/ex-a/export", { method: "POST", headers: { cookie: admin.cookie, origin: TRUSTED, "content-type": "text/plain" }, body: "{}" })).status).toBe(400);
    // An admin of A with the read role in B (C139).
    expect((await post("ex-b", { cookie: admin.cookie }, "{}")).status).toBe(403);
    expect(await audits("ex-a")).toHaveLength(0);
    expect(await audits("ex-b")).toHaveLength(0);
  });
});

describe("the bounds (C140)", () => {
  it("runs one export of a venue at a time and EXPORT_CONCURRENCY on the instance, and frees the slot when the reader leaves", async () => {
    const admin = await session({ "ex-a": "admin", "ex-b": "admin", "ex-c": "admin" });
    const first = await post("ex-a", { cookie: admin.cookie }, "{}");
    expect(first.status).toBe(200);
    const busy = await post("ex-a", { cookie: admin.cookie }, "{}");
    expect(busy.status).toBe(503);
    expect(busy.headers.get("retry-after")).toBe("60");
    expect(((await busy.json()) as any).code).toBe("venue_busy");
    const second = await post("ex-b", { cookie: admin.cookie }, "{}");
    expect(second.status).toBe(200);
    expect((await post("ex-c", { cookie: admin.cookie }, "{}")).status).toBe(503);
    expect(await audits("ex-a")).toHaveLength(1);
    expect(await audits("ex-c")).toHaveLength(0);
    // The reader of A leaves: its slot comes back. B reads to the end.
    await first.body!.cancel();
    JSON.parse(await second.text());
    const again = await post("ex-c", { cookie: admin.cookie }, "{}");
    expect(again.status).toBe(200);
    await again.text();
  });

  it("refuses to start when the exports and the demo's builds leave fewer than 3 pool connections", () => {
    expect(exportConcurrencyFromEnv({})).toBe(2);
    expect(exportConcurrencyFromEnv({ EXPORT_CONCURRENCY: "7" })).toBe(7);
    expect(() => exportConcurrencyFromEnv({ EXPORT_CONCURRENCY: "8" })).toThrow(/at least 3 connections/);
    expect(() => exportConcurrencyFromEnv({ EXPORT_CONCURRENCY: "0" })).toThrow(/positive integer/);
    expect(() => exportConcurrencyFromEnv({ EXPORT_CONCURRENCY: "two" })).toThrow(/positive integer/);
    expect(exportConcurrencyFromEnv({ DEMO_MODE: "1" })).toBe(2);
    expect(() => exportConcurrencyFromEnv({ DEMO_MODE: "1", EXPORT_CONCURRENCY: "5" })).toThrow(/DEMO_PROVISION_CONCURRENCY/);
    expect(() => exportConcurrencyFromEnv({ DATABASE_POOL_MAX: "4", EXPORT_CONCURRENCY: "2" })).toThrow(/DATABASE_POOL_MAX=4/);
  });

  it("cuts an export whose reader stops for the idle limit: no counts, not JSON, the entry stays, and the log holds no value", async () => {
    await reservation("ex-a", "r-1", { guestName: "Leocadia Urrutia", guestContact: "leocadia@example.com" });
    const lines: string[] = [];
    const started = await startVenueExport(db, "ex-a", null, { limits: { idleMs: 300 }, log: (line) => lines.push(line) });
    if (!started.ok) throw new Error("not started");
    let text = (await started.run.chunks.next()).value as string;
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await started.run.done).toEqual({ complete: false, cause: "timeout" });
    try {
      for await (const chunk of started.run.chunks) text += chunk;
    } catch {
      // The export ended under the reader.
    }
    expect(text).not.toContain('"complete"');
    expect(() => JSON.parse(text)).toThrow();
    expect(await audits("ex-a")).toHaveLength(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^venue export venue=ex-a entry=1 cut cause=timeout rows services=0 .* duration_ms=\d+$/);
    expect(lines[0]).not.toMatch(/Leocadia|leocadia/);
  });

  it("cuts an export whose connection the server ends, with no unhandled error", async () => {
    await reservation("ex-a", "r-1");
    const started = await startVenueExport(db, "ex-a", null, { log: () => undefined });
    if (!started.ok) throw new Error("not started");
    await started.run.chunks.next();
    // What the server's own idle timeout does: it ends the session while the reader waits.
    await db.execute(sql`select pg_terminate_backend(pid) from pg_stat_activity
      where datname = current_database() and state = 'idle in transaction' and pid <> pg_backend_pid()`);
    expect(await started.run.done).toEqual({ complete: false, cause: "error" });
    await expect(started.run.chunks.next()).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 200));
  });

  it("survives the server ending a connection the export already cut", async () => {
    await reservation("ex-a", "r-1");
    const pool = db.$client;
    const connect = pool.connect.bind(pool);
    let client: PoolClient | undefined;
    const spy = vi.spyOn(pool, "connect").mockImplementation((async () => (client = await connect())) as never);
    try {
      const started = await startVenueExport(db, "ex-a", null, { log: () => undefined });
      if (!started.ok) throw new Error("not started");
      await started.run.chunks.next();
      started.run.stop("timeout");
      // The server's own idle timeout, landing on the connection the engine is closing. With no listener left, this
      // `error` event would be thrown out of the emitter and end the API process.
      expect(() => client!.emit("error", Object.assign(new Error("idle-in-transaction timeout"), { code: "25P03" }))).not.toThrow();
      expect(await started.run.done).toEqual({ complete: false, cause: "timeout" });
    } finally {
      spy.mockRestore();
    }
  });

  it("cuts an export at the snapshot limit, and the connection goes back", async () => {
    for (let i = 0; i < 1500; i++) await reservation("ex-a", `r-${String(i).padStart(4, "0")}`);
    const started = await startVenueExport(db, "ex-a", null, { limits: { snapshotMs: 1 }, log: () => undefined });
    if (!started.ok) throw new Error("not started");
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect(async () => {
      for await (const _ of started.run.chunks) void _;
    }).rejects.toThrow();
    expect(await started.run.done).toEqual({ complete: false, cause: "timeout" });
    // The pool still serves.
    const { rows } = await db.execute<{ n: number }>(sql`select count(*)::int as n from reservations`);
    expect(rows[0]!.n).toBe(1500);
  });

  it("logs one line for a complete export with each section's rows and no value", async () => {
    await reservation("ex-a", "r-1", { guestName: "Leocadia Urrutia" });
    const lines: string[] = [];
    const started = await startVenueExport(db, "ex-a", null, { log: (line) => lines.push(line) });
    if (!started.ok) throw new Error("not started");
    for await (const _ of started.run.chunks) void _;
    expect(lines).toEqual([expect.stringMatching(/^venue export venue=ex-a entry=1 complete rows services=0 .*reservations=1 .*audit=1 events=0 duration_ms=\d+$/)]);
  });

  describe("with DEMO_MODE=1", () => {
    afterEach(() => {
      delete process.env.DEMO_MODE;
    });

    it("exports as any instance does, without the sandbox record", async () => {
      const admin = await session({ "ex-a": "admin" });
      await db.insert(demoSandboxes).values({ userId: admin.userId, venueId: "ex-a", normalizedEmail: "sandbox-visitor@example.com" });
      process.env.DEMO_MODE = "1";
      const res = await post("ex-a", { cookie: admin.cookie }, "{}");
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(JSON.parse(text).complete).toBe(true);
      expect(text).not.toContain("sandbox-visitor");
    });
  });
});

function venueExport(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, ["--import", "tsx", "src/db/venue-export.ts", ...args], { cwd: API, env: process.env });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
  return new Promise((resolve) => child.on("close", (code) => resolve({ code, stdout, stderr })));
}

describe("the operator command venue:export", () => {
  it("writes the document and records the operator as a null actor; the reason reaches only its log line", async () => {
    await reservation("ex-a", "r-1");
    const run = await venueExport(["--", "--venue", "ex-a", "--reason", "Ticket 2027/14"]);
    expect(run.code, run.stderr).toBe(0);
    const doc = JSON.parse(run.stdout);
    expect(doc).toMatchObject({ venueId: "ex-a", exportedBy: null, complete: true });
    expect(doc.reservations).toHaveLength(1);
    expect(doc.audit).toEqual([expect.objectContaining({ id: doc.auditEntryId, action: "venue_exported", actorUserId: null })]);
    expect(run.stdout).not.toContain("Ticket 2027/14");
    expect(run.stderr).toMatch(new RegExp(`venue=ex-a entry=${doc.auditEntryId} complete .* reason="Ticket 2027/14"`));
  });

  it("exits non-zero and writes nothing without a venue, without a reason, or for an unknown venue", async () => {
    for (const args of [["--reason", "x"], ["--venue", "ex-a"], ["--venue", "ex-a", "--reason", "  "]]) {
      const run = await venueExport(args);
      expect(run.code, args.join(" ")).toBe(2);
      expect(run.stdout).toBe("");
    }
    const unknown = await venueExport(["--venue", "nowhere", "--reason", "x"]);
    expect(unknown.code).toBe(1);
    expect(unknown.stdout).toBe("");
    expect(await audits("ex-a")).toHaveLength(0);
  });
});
