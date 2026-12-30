// When the API runs retention: soon after it starts and then every hour. An API that restarts more often than hourly
// still has to delete what is due (ADR-0067).
import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { reservations, services, tables, venues } from "../src/db/schema";
import { createReservation } from "../src/lib/reservations";
import { FIRST_RETENTION_MS, RETENTION_INTERVAL_MS, scheduleRetention } from "../src/lib/retention-status";
import { addDays, nightOf } from "../src/lib/time";
import { waitUntil } from "./event-park";

/** When each pass of this process started. The API started as its own process runs the real one. */
const passes = vi.hoisted((): number[] => []);
vi.mock("../src/lib/retention", async (original) => ({
  ...(await original<typeof import("../src/lib/retention")>()),
  runRetention: async () => {
    passes.push(Date.now());
    return { venues: 0, failures: [] };
  },
}));

const VENUE = "retention-schedule";
const MINUTE = 60_000;

let booked = 0;
/** A booking with an allergy, `days` from tonight. */
async function book(days: number): Promise<string> {
  const result = await createReservation(
    db,
    VENUE,
    {
      date: addDays(nightOf(new Date(), "05:00", "Europe/Madrid"), days),
      time: "13:00",
      partySize: 2,
      tableIds: [String(++booked)],
      guestName: "Ana",
      dietary: { allergens: ["peanuts"], diets: [], note: "", consentVersion: null },
      origin: { channel: "staff", actor: null },
    },
    `schedule-${booked}`,
  );
  if (!result.ok) throw new Error(`refused: ${result.code}`);
  return result.id;
}
const holds = async (id: string) => (await db.select().from(reservations).where(eq(reservations.id, id)))[0].dietary !== null;

beforeAll(migrateDb);
beforeEach(async () => {
  booked = 0;
  passes.length = 0;
  await db.execute(sql`TRUNCATE TABLE venues, idempotency_keys RESTART IDENTITY CASCADE`);
  await db.insert(venues).values({ id: VENUE, timezone: "Europe/Madrid", dayChangeTime: "05:00", enabled: true });
  await db.insert(services).values({ venueId: VENUE, name: "all", openStart: "00:00", openEnd: "24:00" });
  await db.insert(tables).values(Array.from({ length: 9 }, (_, i) => ({ id: String(i + 1), venueId: VENUE, name: `T${i + 1}`, seats: 4 })));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the schedule", () => {
  it("runs a pass a minute after the start, then every hour, and none once stopped", async () => {
    vi.useFakeTimers();
    const from = Date.now();
    const stop = scheduleRetention(db);
    await vi.advanceTimersByTimeAsync(2 * RETENTION_INTERVAL_MS + MINUTE);
    expect(passes.map((at) => at - from)).toEqual([MINUTE, RETENTION_INTERVAL_MS, 2 * RETENTION_INTERVAL_MS]);
    stop();
    await vi.advanceTimersByTimeAsync(3 * RETENTION_INTERVAL_MS);
    expect(passes).toHaveLength(3);
  });

  it("runs a pass in each life of an API that restarts every 20 minutes", async () => {
    vi.useFakeTimers();
    for (let life = 1; life <= 4; life++) {
      const stop = scheduleRetention(db);
      await vi.advanceTimersByTimeAsync(20 * MINUTE);
      stop();
      expect(passes).toHaveLength(life);
    }
  });

  it("stopped before its first pass, runs none", async () => {
    vi.useFakeTimers();
    scheduleRetention(db)();
    await vi.advanceTimersByTimeAsync(2 * RETENTION_INTERVAL_MS);
    expect(passes).toEqual([]);
  });
});

describe("the API as its own process", { timeout: 60_000 }, () => {
  const children: ChildProcess[] = [];
  afterEach(() => {
    for (const child of children.splice(0)) child.kill("SIGKILL");
  });

  async function startApi() {
    const child = spawn(process.execPath, ["--import", "tsx", "--import", "./test/retention-schedule-preload.mjs", "src/index.ts"], {
      cwd: resolve(import.meta.dirname, ".."),
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: process.env.DATABASE_URL,
        PORT: "0",
        TEST_FIRST_RETENTION_MS: String(FIRST_RETENTION_MS),
      },
    });
    children.push(child);
    let output = "";
    child.stdout!.on("data", (chunk) => (output += chunk));
    child.stderr!.on("data", (chunk) => (output += chunk));
    await waitUntil(async () => /listening on port \d+/.test(output), "the API to listen", 30_000);
    return { child, url: `http://127.0.0.1:${/listening on port (\d+)/.exec(output)![1]}` };
  }

  it("deletes what is due after each start, killed and started again, and nothing of a coming visit", async () => {
    const ahead = await book(1);
    for (let life = 0; life < 2; life++) {
      const due = await book(-8);
      const api = await startApi();
      await waitUntil(async () => !(await holds(due)), "the first pass to delete the allergy", 20_000);
      expect((await fetch(`${api.url}/health/retention`)).status).toBe(200);
      const gone = new Promise((done) => api.child.once("exit", done));
      api.child.kill("SIGKILL");
      await gone;
    }
    expect(await holds(ahead)).toBe(true);
  });
});
