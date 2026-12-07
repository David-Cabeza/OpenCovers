// C122: the operator command `logo:remove` takes a logo down by its public id. Run as the operator runs it, in its
// own process against the test database.
import { spawn } from "node:child_process";
import { eq, sql } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { venueLogos, venues } from "../src/db/schema";
import { getLogo, setLogo } from "../src/lib/logo";
import { readLogo } from "../src/lib/logo-image";
import { png } from "./logo-files";

const API = new URL("..", import.meta.url).pathname;
const VENUE = "logo-takedown";
const NAME = "Casa Takedown";

function logoRemove(...args: string[]): Promise<{ code: number | null; output: string }> {
  const child = spawn(process.execPath, ["--import", "tsx", "src/db/logo-remove.ts", ...args], { cwd: API, env: process.env });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
  return new Promise((resolve) => child.on("close", (code) => resolve({ code, output })));
}

async function upload(key: string, width: number) {
  const read = readLogo(png(width, 64), "image/png");
  if (!read.ok) throw new Error(read.code);
  const result = await setLogo(db, VENUE, key, read.image, null);
  if (!result.ok) throw new Error(result.code);
}

const version = async () => (await db.select({ v: venueLogos.version }).from(venueLogos).where(eq(venueLogos.venueId, VENUE)))[0]!.v;

beforeAll(async () => {
  await migrateDb();
  await db.execute(sql`TRUNCATE TABLE idempotency_keys, venues RESTART IDENTITY CASCADE`);
  await db.insert(venues).values({ id: VENUE, name: NAME, timezone: "Europe/Madrid" });
});

it("empties the logo with that public id, raises its version, prints no venue, and lets the venue upload again", async () => {
  await upload("k1", 64);
  const [{ publicId }] = await db.select({ publicId: venueLogos.publicId }).from(venueLogos).where(eq(venueLogos.venueId, VENUE)) as [{ publicId: string }];

  const first = await logoRemove("--", publicId);
  expect(first.code, first.output).toBe(0);
  expect(first.output).toContain(`logo:remove ${publicId}: 1 logo removed`);
  expect(first.output).not.toContain(VENUE);
  expect(first.output).not.toContain(NAME);
  expect(await getLogo(db, VENUE, null)).toBeNull();
  expect(await version()).toBe(2);
  const [bytes] = (await db.execute(sql`select bytes from venue_logos where venue_id = ${VENUE}`)).rows as { bytes: Buffer | null }[];
  expect(bytes!.bytes).toBeNull();

  // Twice is safe: it exits non-zero and changes nothing.
  const again = await logoRemove("--", publicId);
  expect(again.code).toBe(1);
  expect(again.output).toContain(`logo:remove ${publicId}: 0 logo removed`);
  expect(await version()).toBe(2);

  await upload("k2", 80);
  expect(await getLogo(db, VENUE, null)).toMatchObject({ version: 3, width: 80 });
});

it("exits non-zero for an unknown public id, and asks for exactly one id", async () => {
  const before = await version();
  const unknown = await logoRemove("--", "B".repeat(22));
  expect(unknown.code).toBe(1);
  expect(unknown.output).toContain("0 logo removed");
  expect(await version()).toBe(before);

  expect((await logoRemove()).code).toBe(2);
  expect((await logoRemove("a", "b")).code).toBe(2);
});
