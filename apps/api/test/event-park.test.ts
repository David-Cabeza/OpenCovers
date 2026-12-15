import pg from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { holdPark, parked, waitingElsewhere, waitUntil } from "./event-park";

// pg_locks lists every database of the cluster, and parallel workers each own one (see databases.ts) and share the park
// key. The helpers must count only the locks of the database under test, or a writer parked in a neighbour's database
// answers "the booking has parked" and "the save is blocked" for the wrong test.

const clients: pg.Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.end().catch(() => {})));
});

async function connect(database?: string) {
  const url = new URL(process.env.DATABASE_URL!);
  if (database) url.pathname = `/${database}`;
  const client = new pg.Client({ connectionString: url.href });
  await client.connect();
  clients.push(client);
  return client;
}

describe("park helpers across databases", () => {
  it("does not see a writer waiting on the park key or on another advisory lock in a neighbouring database", async () => {
    const holder = await connect("postgres");
    const waiters = [await connect("postgres"), await connect("postgres")];
    for (const key of [4242, 4243]) await holder.query("select pg_advisory_lock($1)", [key]);
    [4242, 4243].forEach((key, i) => void waiters[i].query("select pg_advisory_lock($1)", [key]).catch(() => {}));
    await waitUntil(async () => {
      const { rows } = await holder.query("select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted");
      return rows[0].n >= 2;
    }, "the neighbour's writer to wait");
    expect(await parked()).toBe(0);
    expect(await waitingElsewhere()).toBe(0);
  });

  it("still sees a writer parked in its own database", async () => {
    const park = await holdPark();
    const writer = await connect();
    void writer.query("select pg_advisory_lock(4242)").catch(() => {});
    await waitUntil(async () => (await parked()) === 1, "a writer to park");
    await park.release();
  });
});
