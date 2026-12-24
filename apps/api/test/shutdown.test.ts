import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { reservations, services, tables, venues, webhookEndpoints } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { runRetention } from "../src/lib/retention";
import { SHUTDOWN_DEADLINE_MS, shutDown } from "../src/lib/shutdown";
import { createWebhook } from "../src/lib/webhooks";
import { waitUntil } from "./event-park";

const root = path.resolve(import.meta.dirname, "../../..");
const apiDir = path.join(root, "apps/api");
const VENUE = "venue-stop";
const KEY = "stop-test-key";
const children: ChildProcess[] = [];

/** The API as its own process, as `apps/api/Dockerfile` runs it, on this worker's database. */
async function startApi(env: Record<string, string> = {}) {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "--import", "./test/shutdown-mail-preload.mjs", "src/index.ts"],
    { cwd: apiDir, env: { PATH: process.env.PATH, DATABASE_URL: process.env.DATABASE_URL, PORT: "0", RATE_LIMIT: "off", ...env } },
  );
  children.push(child);
  let output = "";
  child.stdout!.on("data", (chunk) => (output += chunk));
  child.stderr!.on("data", (chunk) => (output += chunk));
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
    child.on("exit", (code, signal) => resolve({ code, signal })),
  );
  await waitUntil(async () => /listening on port \d+/.test(output), "the API to listen", 30_000);
  const port = Number(/listening on port (\d+)/.exec(output)![1]);
  return { child, exited, url: `http://127.0.0.1:${port}`, output: () => output };
}

const book = (url: string, date = "2030-05-10") =>
  fetch(`${url}/v1/venues/${VENUE}/reservations`, {
    method: "POST",
    headers: { apikey: KEY, "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
    body: JSON.stringify({ date, time: "20:00", partySize: 2, guest: { name: "Stop Test", contact: "guest@example.com" } }),
  });

const booked = () => db.select().from(reservations).where(eq(reservations.venueId, VENUE));

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE TABLE venues, idempotency_keys, api_keys RESTART IDENTITY CASCADE`);
  await db.insert(venues).values({ id: VENUE, timezone: "Europe/Madrid", enabled: true, notificationsEnabled: true });
  await db.insert(services).values({ venueId: VENUE, name: "dinner", openStart: "19:00", openEnd: "23:00" });
  await db.insert(tables).values([{ id: "1", venueId: VENUE, name: "T1", seats: 4 }]);
  await addKey(db, KEY, "stop-test", [VENUE], "write");
});

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
});

describe("a stop signal", { timeout: 60_000 }, () => {
  it("answers the booking in flight, takes no new connection and then exits cleanly", async () => {
    const api = await startApi();
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    try {
      await holder.query("begin");
      await holder.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`planner:${VENUE}`]);
      const answer = book(api.url);
      answer.catch(() => {});
      await waitUntil(
        async () => (await holder.query("select 1 from pg_locks where locktype = 'advisory' and not granted")).rowCount! > 0,
        "the booking to wait on the venue's lock",
      );

      api.child.kill("SIGTERM");
      await waitUntil(async () => api.output().includes("stopping:"), "the stop to begin");
      await expect(fetch(`${api.url}/health`)).rejects.toThrow();
      await holder.query("commit");

      const response = await answer;
      expect(response.status).toBe(200);
      expect(await api.exited).toEqual({ code: 0, signal: null });
      expect(await booked()).toHaveLength(1);
      expect(api.output()).toContain("stopped");
    } finally {
      await holder.end();
    }
  });

  it("sends the mail a booking already answered started", async () => {
    const api = await startApi({ RESEND_API_KEY: "test-key", RESEND_FROM_EMAIL: "bookings@example.com", TEST_MAIL_DELAY_MS: "1500" });
    expect((await book(api.url)).status).toBe(200);
    await waitUntil(async () => api.output().includes("mail: sending"), "the mail to start");
    expect(api.output()).not.toContain("mail: sent");

    api.child.kill("SIGTERM");
    expect(await api.exited).toEqual({ code: 0, signal: null });
    expect(api.output()).toContain("mail: sent");
    expect((await db.execute(sql`select kind from sent_emails where venue_id = ${VENUE}`)).rows).toEqual([{ kind: "confirmation" }]);
  });

  it("finishes the webhook delivery in flight, records it and starts no other", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const received: string[] = [];
    const receiver = createServer(async (req, res) => {
      received.push(String(req.headers["opencovers-event-id"]));
      await held;
      res.end();
    });
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    try {
      const hook = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
      const created = await createWebhook(db, VENUE, hook, { allowInsecure: true, resolveHost: async () => [] });
      expect(created.ok).toBe(true);
      const api = await startApi({ WEBHOOK_ALLOW_INSECURE: "true" });
      expect((await book(api.url)).status).toBe(200);
      expect((await book(api.url, "2030-05-11")).status).toBe(200);
      await waitUntil(async () => received.length === 1, "a delivery to reach the receiver", 30_000);

      api.child.kill("SIGTERM");
      await waitUntil(async () => api.output().includes("stopping:"), "the stop to begin");
      release();
      expect(await api.exited).toEqual({ code: 0, signal: null });
      const [endpoint] = await db.select().from(webhookEndpoints).where(eq(webhookEndpoints.venueId, VENUE));
      expect({ received: received.length, cursor: String(endpoint.lastEventId), failures: endpoint.failures }).toEqual({
        received: 1,
        cursor: received[0],
        failures: 0,
      });
    } finally {
      release();
      receiver.closeAllConnections();
      receiver.close();
    }
  });
});

describe("the server while stopping", () => {
  it("closes a connection with the answer to a request it gets while stopping", async () => {
    const server = createServer((_req, res) => res.end());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const socket = connect((server.address() as AddressInfo).port, "127.0.0.1");
    let received = "";
    socket.on("data", (chunk) => (received += chunk));
    const ended = new Promise((resolve) => socket.on("end", resolve));
    await new Promise((resolve) => socket.on("connect", resolve));
    // Half a request: the connection is busy, so the stop neither closes it nor has seen the request yet.
    socket.write("GET / HTTP/1.1\r\nHost: api\r\n");
    await new Promise((resolve) => setTimeout(resolve, 50));
    shutDown({ server, stop: () => {}, close: async () => {}, exit: () => {} });
    socket.write("\r\n");
    await ended;
    expect(received).toMatch(/^HTTP\/1\.1 200/);
    expect(received).toMatch(/^connection: close\r$/im);
  });
});

describe("the shutdown deadline", () => {
  it("leaves with a failure code when a request never ends", async () => {
    let arrived = () => {};
    const inFlight = new Promise<void>((resolve) => (arrived = resolve));
    const server = createServer(() => arrived());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const request = fetch(url);
    request.catch(() => {});
    await inFlight;
    const codes: number[] = [];
    shutDown({ server, stop: () => {}, close: async () => {}, deadlineMs: 100, exit: (code) => codes.push(code) });
    await waitUntil(async () => codes.length > 0, "the deadline");
    expect(codes).toEqual([1]);
    server.closeAllConnections();
  });

  it("is shorter than the time each compose file gives the API to stop", () => {
    for (const file of ["compose.prod.yaml", "compose.demo.yaml"]) {
      const api = /^ {2}api:\n([\s\S]*?)(?=^ {2}\w+:\n)/m.exec(readFileSync(path.join(root, file), "utf8"))![1];
      const grace = Number(/^ {4}stop_grace_period: (\d+)s$/m.exec(api)?.[1]);
      expect(grace * 1000, file).toBeGreaterThan(SHUTDOWN_DEADLINE_MS);
    }
  });

  it("is not waited out by the demo's cleanup loop, which a deploy stops before it starts the new proxy", () => {
    const demo = readFileSync(path.join(root, "compose.demo.yaml"), "utf8");
    const cleanup = /^ {2}cleanup:\n([\s\S]*?)(?=^ {2}\w+:\n)/m.exec(demo)![1];
    expect(cleanup).toMatch(/^ {4}init: true$/m);
  });
});

describe("the API image's start command", () => {
  it("does not let pnpm reinstall into the read-only image", () => {
    expect(readFileSync(path.join(apiDir, "Dockerfile"), "utf8")).toMatch(/^ENV .*\bpnpm_config_verify_deps_before_run=false\b/m);
  });

  it("hands the stop signal to the API process", async () => {
    const command = JSON.parse(/^CMD (\[.*\])$/m.exec(readFileSync(path.join(apiDir, "Dockerfile"), "utf8"))![1]) as string[];
    // Stand-ins for the two programs the command runs: the API one says whether the signal reached it.
    const bin = mkdtempSync(path.join(tmpdir(), "oc-cmd-"));
    const api = '#!/bin/sh\ntrap "echo api got TERM; exit 0" TERM\necho api up\nwhile :; do sleep 0.05; done\n';
    writeFileSync(path.join(bin, "node"), api);
    writeFileSync(path.join(bin, "pnpm"), `#!/bin/sh\n[ "$1" = db:migrate ] && exit 0\n"${path.join(bin, "node")}"\n`);
    for (const name of ["node", "pnpm"]) chmodSync(path.join(bin, name), 0o755);
    const child = spawn(command[0], command.slice(1), { env: { PATH: `${bin}:${process.env.PATH}` }, detached: true });
    try {
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      await waitUntil(async () => output.includes("api up"), "the API stand-in to start");
      child.kill("SIGTERM");
      await new Promise((resolve) => child.on("exit", resolve));
      expect(output).toContain("api got TERM");
    } finally {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        // The whole group is already gone.
      }
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe("retention while stopping", () => {
  it("starts no step once the process is stopping", async () => {
    await db.execute(
      sql`insert into reservations (id, venue_id, date, starts_at, ends_at, party_size, status, guest_name)
          values ('old', ${VENUE}, '2015-01-01', '2015-01-01T20:00Z', '2015-01-01T22:00Z', 2, 'attended', 'Old Guest')`,
    );
    const stopped = new AbortController();
    stopped.abort();
    await runRetention(db, new Date(), undefined, stopped.signal);
    expect((await booked())[0].guestName).toBe("Old Guest");
    await runRetention(db);
    expect((await booked())[0].guestName).toBe("");
  });
});
