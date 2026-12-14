// Latency benchmark for the main reads and one write, in process (app.request), one sequential client.
// It creates a throwaway database, seeds an invented venue, measures, and drops the database. It never reads
// DATABASE_URL, so it cannot touch real data: the only connection it needs is an admin URL to create the database.
//
// Run:  pnpm bench                      (from the repo root; see docs/benchmark.md)
// Env:  BENCH_ADMIN_URL  server to create the throwaway database on (default postgres://postgres:postgres@localhost:5432/postgres)
//       BENCH_RUNS       measured requests per read endpoint and pass (default 40)
//       BENCH_WRITES     bookings created per pass (default 30)
//       BENCH_PASSES     passes (default 3)
// Output: a table on stderr, one JSON line on stdout (schema "opencovers-bench/1"). Exit code 1 if any answer was not
// the expected status or the p50 of an endpoint differs by more than 30% between passes.
import { availableParallelism, loadavg } from "node:os";
import { Client } from "pg";

const ADMIN_URL = process.env.BENCH_ADMIN_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const RUNS = Number(process.env.BENCH_RUNS ?? 150);
const WRITES = Number(process.env.BENCH_WRITES ?? 30);
const PASSES = Number(process.env.BENCH_PASSES ?? 3);
const WARMUP = 5;
const TOLERANCE = 0.3;
const dbName = `opencovers_bench_${process.pid}_${Date.now()}`;
const url = new URL(ADMIN_URL);
url.pathname = `/${dbName}`;

// Set before the app modules load: the pool reads DATABASE_URL when db/client is first imported.
process.env.DATABASE_URL = url.toString();
process.env.RATE_LIMIT = "off";
process.env.RESEND_API_KEY = "";

const admin = new Client({ connectionString: ADMIN_URL });
await admin.connect();
await admin.query(`CREATE DATABASE "${dbName}"`);

let failed = false;
try {
  const { default: app } = await import("../src/app");
  const { db } = await import("../src/db/client");
  const { migrateDb } = await import("../src/db/migrate");
  const { services, tables, venues } = await import("../src/db/schema");
  const { addKey } = await import("../src/lib/api-keys");
  const { addDays, localDateTime } = await import("../src/lib/time");
  await migrateDb();

  const V = "bench";
  const KEY = "bench-admin-key-0123456789abcdefghij";
  await db.insert(venues).values({ enabled: true, id: V, name: "Casa Bench", timezone: "Europe/Madrid" });
  await db.insert(services).values([
    { venueId: V, name: "lunch", openStart: "13:00", openEnd: "16:00" },
    { venueId: V, name: "dinner", openStart: "20:00", openEnd: "23:30" },
  ]);
  await db.insert(tables).values(
    Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, venueId: V, name: `T${i}`, seats: [2, 2, 4, 4, 6][i % 5]! })),
  );
  await addKey(db, KEY, "bench", [V], "admin");
  const H = { apikey: KEY, "content-type": "application/json" };
  const on = await app.request(`/v1/venues/${V}/online-booking`, {
    method: "PUT",
    headers: H,
    body: JSON.stringify({ enabled: true, privacyNoticeUrl: "https://casa.example.com/privacy" }),
  });
  const bookingKey = ((await on.json()) as { bookingKey: string }).bookingKey;
  const today = localDateTime(new Date(), "Europe/Madrid").date;
  const DAY = addDays(today, 10);

  // Seed: 14 days around DAY with 40 bookings each, so reads see a busy calendar. Not measured.
  const times = ["13:00", "13:30", "14:00", "14:30", "15:00", "20:00", "20:30", "21:00", "21:30", "22:00", "22:30"];
  let guestN = 0;
  async function book(date: string, i: number, d: number): Promise<number> {
    const body = {
      date,
      time: times[(i * 7 + d) % times.length],
      partySize: 2 + ((i + d) % 4),
      guest: { name: `Guest ${guestN}`, contact: `g${guestN++}@example.com` },
    };
    const res = await app.request(`/v1/venues/${V}/reservations`, {
      method: "POST",
      headers: { ...H, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    if (res.status !== 200 && !firstFailure) firstFailure = `${res.status} ${text.slice(0, 200)}`;
    return res.status;
  }
  let firstFailure = "";
  let seedFailed = 0;
  for (let d = 0; d < 14; d++) for (let i = 0; i < 40; i++) if ((await book(addDays(DAY, d - 3), i, d)) !== 200) seedFailed++;
  if (seedFailed > 0) throw new Error(`the seed lost ${seedFailed} bookings; first failure: ${firstFailure}`);

  type Sample = { wall: number; cpu: number };
  const reads: Array<{ name: string; path: string; headers: Record<string, string>; runs?: number }> = [
    { name: "staff_availability_p2", path: `/v1/venues/${V}/availability?date=${DAY}&partySize=2`, headers: H },
    { name: "staff_availability_p6", path: `/v1/venues/${V}/availability?date=${DAY}&partySize=6`, headers: H },
    { name: "public_availability_p2", path: `/v1/public/${bookingKey}/availability?date=${DAY}&partySize=2`, headers: {} },
    { name: "public_days_14_p2", path: `/v1/public/${bookingKey}/days?partySize=2&days=14&from=${addDays(DAY, -3)}`, headers: {}, runs: Math.ceil(RUNS / 5) },
  ];

  const pct = (xs: number[], q: number) => {
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
  };
  const r1 = (n: number) => Math.round(n * 10) / 10;
  function summarize(samples: Sample[], statuses: Record<number, number>, expected: number, bytes: number) {
    const wallP50 = pct(samples.map((s) => s.wall), 0.5);
    const cpuP50 = pct(samples.map((s) => s.cpu), 0.5);
    const non200 = Object.entries(statuses).reduce((n, [code, c]) => n + (Number(code) === expected ? 0 : c), 0);
    return {
      n: samples.length,
      p50: r1(wallP50),
      p95: r1(pct(samples.map((s) => s.wall), 0.95)),
      cpuP50: r1(cpuP50),
      // Where the time goes: the API process computing (cpu) or waiting on PostgreSQL and the event loop (wait).
      limit: cpuP50 >= 0.7 * wallP50 ? "cpu" : "wait",
      non200,
      bytes,
    };
  }

  const passes: Array<Record<string, ReturnType<typeof summarize>>> = [];
  // Pass -1 is a warm-up (JIT, connection pool, caches) and is not reported.
  for (let p = -1; p < PASSES; p++) {
    const out: Record<string, ReturnType<typeof summarize>> = {};
    for (const r of reads) {
      const samples: Sample[] = [];
      const statuses: Record<number, number> = {};
      let bytes = 0;
      for (let i = 0; i < (r.runs ?? RUNS) + WARMUP; i++) {
        const c0 = process.cpuUsage();
        const t0 = performance.now();
        const res = await app.request(r.path, { headers: r.headers });
        const text = await res.text();
        const wall = performance.now() - t0;
        const c = process.cpuUsage(c0);
        statuses[res.status] = (statuses[res.status] ?? 0) + 1;
        bytes = text.length;
        if (i >= WARMUP) samples.push({ wall, cpu: (c.user + c.system) / 1000 });
      }
      out[r.name] = summarize(samples, statuses, 200, bytes);
    }
    // Writes: a day range of its own per pass, past the seeded and read days, so passes do not change each other's reads.
    const samples: Sample[] = [];
    const statuses: Record<number, number> = {};
    const base = addDays(DAY, 14 + p * 3);
    for (let i = 0; i < WRITES; i++) {
      const c0 = process.cpuUsage();
      const t0 = performance.now();
      const status = await book(addDays(base, i % 3), i % 14, p + 1);
      const wall = performance.now() - t0;
      const c = process.cpuUsage(c0);
      statuses[status] = (statuses[status] ?? 0) + 1;
      samples.push({ wall, cpu: (c.user + c.system) / 1000 });
    }
    out.booking_write = summarize(samples, statuses, 200, 0);
    if (p >= 0) passes.push(out);
  }

  const names = Object.keys(passes[0]!);
  const spread: Record<string, number> = {};
  for (const n of names) {
    const p50s = passes.map((x) => x[n]!.p50);
    spread[n] = Math.round(((Math.max(...p50s) - Math.min(...p50s)) / Math.min(...p50s)) * 1000) / 1000;
  }
  const non200 = passes.reduce((t, x) => t + Object.values(x).reduce((s, e) => s + e.non200, 0), 0);
  const stable = Object.values(spread).every((s) => s <= TOLERANCE);
  failed = non200 > 0 || !stable;

  console.error(`bench: ${PASSES} passes, ${RUNS} reads and ${WRITES} writes per pass, db ${dbName}`);
  console.error("endpoint                 p50ms   p95ms  cpuP50  limit  non200  p50 spread across passes");
  for (const n of names) {
    const last = passes[passes.length - 1]![n]!;
    console.error(
      `${n.padEnd(24)} ${String(last.p50).padStart(6)} ${String(last.p95).padStart(7)} ${String(last.cpuP50).padStart(7)}  ${last.limit.padEnd(5)} ${String(last.non200).padStart(7)}  ${(spread[n]! * 100).toFixed(0)}%`,
    );
  }
  if (firstFailure) console.error(`first write failure: ${firstFailure}`);
  const load = Math.round(loadavg()[0]! * 10) / 10;
  const cores = availableParallelism();
  if (load > cores) console.error(`warning: load average ${load} is above the ${cores} cores; other work on this machine makes the numbers noisy`);
  console.error(`non-200 answers: ${non200}; p50 within ${TOLERANCE * 100}% across passes: ${stable ? "yes" : "NO"}`);
  console.log(JSON.stringify({ schema: "opencovers-bench/1", passes: PASSES, runs: RUNS, writes: WRITES, non200, stable, loadAverage: load, cores, spread, results: passes }));
} finally {
  // Close the app's pool first: DROP ... WITH (FORCE) would otherwise kill its connections and the pool would log errors.
  await (await import("../src/db/client")).db.$client.end().catch(() => {});
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin.end();
}
process.exit(failed ? 1 : 0);
