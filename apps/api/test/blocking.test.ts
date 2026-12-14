// ADR-0045, step 2: the sealed store, the sealing function and the BLOCKING switch (C136).
import { spawn } from "node:child_process";
import { createPrivateKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { blockedData, venues } from "../src/db/schema";
import {
  blockingFromEnv,
  DEV_PRIVATE_KEY,
  openSealed,
  seal,
  type Blocking,
  type BlockedSubject,
} from "../src/lib/blocking";

const API = new URL("..", import.meta.url).pathname;

function testPair() {
  const pair = generateKeyPairSync("x25519");
  return { publicKey: pair.publicKey.export({ type: "spki", format: "der" }).toString("base64"), privateKey: pair.privateKey };
}

const devPrivate = createPrivateKey({ key: Buffer.from(DEV_PRIVATE_KEY, "base64"), format: "der", type: "pkcs8" });

const subject = (venueId: string, subjectId = "r-1"): BlockedSubject => ({
  venueId,
  subjectKind: "reservation",
  subjectId,
  reason: "erasure",
});

// Values a scan of the table must not find in clear, as text or as the bytes of their UTF-8.
const values = {
  name: "Zuleika Marmolejo",
  email: "zuleika.marmolejo@example.com",
  phone: "+34600112233",
  commentary: "mesa junto a la ventana",
  dietary: { allergens: ["peanuts"], diets: [], note: "anafilaxia grave" },
};

const rowsOf = (venueId: string) => db.select().from(blockedData).where(eq(blockedData.venueId, venueId));

let seq = 0;
async function venue(blockingYears?: number) {
  const id = `blk-${++seq}`;
  await db.insert(venues).values({ id, timezone: "Europe/Madrid", ...(blockingYears ? { blockingYears } : {}) });
  return id;
}

const sealOne = (tx: Parameters<typeof seal>[0], { subjectId, ...group }: BlockedSubject, settings: Blocking) =>
  seal(tx, group, [{ subjectId, values }], settings);

const sealIn = (venueId: string, settings: Blocking, s = subject(venueId)) =>
  db.transaction((tx) => sealOne(tx, s, settings));

beforeAll(async () => {
  await migrateDb();
  await db.execute(sql`TRUNCATE TABLE idempotency_keys, blocked_data, blocked_data_access, venues RESTART IDENTITY CASCADE`);
});

describe("sealing (ADR-0045)", () => {
  it("opens with the private key of the pair whose public key sealed, and gives back the values", async () => {
    const pair = testPair();
    const settings = blockingFromEnv({ BLOCKING_PUBLIC_KEY: pair.publicKey });
    const v = await venue();
    await sealIn(v, settings);
    const [row] = await rowsOf(v);
    expect(row).toMatchObject({ subjectKind: "reservation", subjectId: "r-1", reason: "erasure" });
    expect(settings).toMatchObject({ on: true, development: false, key: { id: row.keyId } });
    expect(openSealed(pair.privateKey, subject(v), row.sealed)).toEqual(values);
  });

  it("seals with the development pair when no key is set outside production", async () => {
    const settings = blockingFromEnv({});
    expect(settings).toMatchObject({ on: true, development: true });
    const v = await venue();
    await sealIn(v, settings);
    const [row] = await rowsOf(v);
    expect(openSealed(devPrivate, subject(v), row.sealed)).toEqual(values);
  });

  it("uses a new ephemeral key each time, so the same values never seal to the same bytes", async () => {
    const settings = blockingFromEnv({});
    const v = await venue();
    await sealIn(v, settings);
    await sealIn(v, settings);
    const [a, b] = await rowsOf(v);
    expect(a.sealed.equals(b.sealed)).toBe(false);
    expect(a.sealed.subarray(1, 33).equals(b.sealed.subarray(1, 33))).toBe(false);
  });

  it("refuses a changed byte, another key, and a row moved to another venue, subject, kind or reason", async () => {
    const settings = blockingFromEnv({});
    const v = await venue();
    await sealIn(v, settings);
    const [row] = await rowsOf(v);
    const open = (key: KeyObject, s: BlockedSubject, bytes: Buffer) => () => openSealed(key, s, bytes);
    for (let i = 0; i < row.sealed.length; i += 7) {
      const bytes = Buffer.from(row.sealed);
      bytes[i] ^= 0x01;
      expect(open(devPrivate, subject(v), bytes), `byte ${i}`).toThrow();
    }
    expect(open(devPrivate, subject(v), row.sealed.subarray(0, 40))).toThrow();
    expect(open(testPair().privateKey, subject(v), row.sealed)).toThrow();
    expect(open(devPrivate, subject("other"), row.sealed)).toThrow();
    expect(open(devPrivate, subject(v, "r-2"), row.sealed)).toThrow();
    expect(open(devPrivate, { ...subject(v), subjectKind: "guest" }, row.sealed)).toThrow();
    expect(open(devPrivate, { ...subject(v), reason: "retention" }, row.sealed)).toThrow();
  });

  it("stores no value in clear, in any column", async () => {
    const v = await venue();
    await sealIn(v, blockingFromEnv({}));
    const { rows } = await db.execute<{ row: string; bytes: string }>(
      sql`select row_to_json(b)::text as row, encode(sealed, 'escape') as bytes from blocked_data b where venue_id = ${v}`,
    );
    expect(rows).toHaveLength(1);
    const words = ["Zuleika", "Marmolejo", "zuleika.marmolejo", "600112233", "ventana", "peanuts", "anafilaxia"];
    for (const word of words) {
      const hex = Buffer.from(word, "utf8").toString("hex");
      expect(rows[0].row.toLowerCase()).not.toContain(word.toLowerCase());
      expect(rows[0].row).not.toContain(hex);
      expect(rows[0].bytes).not.toContain(word);
    }
  });

  it("dates the row with the venue's blockingYears from the time of the transaction, and returns that date", async () => {
    for (const [years, expected] of [[undefined, 3], [1, 1], [6, 6]] as const) {
      const v = await venue(years);
      const until = await sealIn(v, blockingFromEnv({}));
      const [row] = await rowsOf(v);
      expect(until?.getTime()).toBe(row.destroyAfter.getTime());
      const { rows } = await db.execute<{ ok: boolean; now: boolean }>(
        sql`select destroy_after = blocked_at + make_interval(years => ${expected}) as ok,
          blocked_at > now() - interval '1 minute' as now from blocked_data where venue_id = ${v}`,
      );
      expect(rows[0]).toEqual({ ok: true, now: true });
    }
  });

  it("writes nothing when the caller's transaction rolls back, and throws for a venue that does not exist", async () => {
    const v = await venue();
    const settings = blockingFromEnv({});
    await expect(
      db.transaction(async (tx) => {
        await sealOne(tx, subject(v), settings);
        throw new Error("the clear failed");
      }),
    ).rejects.toThrow("the clear failed");
    expect(await rowsOf(v)).toEqual([]);
    await expect(sealIn("no-such-venue", settings)).rejects.toThrow();
    expect((await db.select().from(blockedData).where(eq(blockedData.venueId, "no-such-venue"))).length).toBe(0);
  });

  it("seals nothing and returns null with BLOCKING=off and with DEMO_MODE=1", async () => {
    const v = await venue();
    for (const env of [{ BLOCKING: "off" }, { DEMO_MODE: "1" }, { DEMO_MODE: "1", BLOCKING: "on" }]) {
      expect(await sealIn(v, blockingFromEnv(env))).toBeNull();
    }
    expect(await rowsOf(v)).toEqual([]);
  });

  it("keeps a venue with sealed rows from being deleted, and refuses a blocking period outside 1 to 6", async () => {
    const v = await venue();
    await sealIn(v, blockingFromEnv({}));
    await expect(db.delete(venues).where(eq(venues.id, v))).rejects.toThrow();
    for (const years of [0, 7, -1]) {
      await expect(db.update(venues).set({ blockingYears: years }).where(eq(venues.id, v))).rejects.toThrow();
    }
  });
});

describe("the BLOCKING switch (C136)", () => {
  const production = { NODE_ENV: "production" };

  it("is on unless set to off, and refuses any other value", () => {
    expect(blockingFromEnv({ BLOCKING: "" })).toMatchObject({ on: true });
    expect(blockingFromEnv({ BLOCKING: "on" })).toMatchObject({ on: true });
    expect(blockingFromEnv({ BLOCKING: "off" })).toEqual({ on: false, why: "off" });
    for (const BLOCKING of ["yes", "1", "ON", "Off"]) {
      expect(() => blockingFromEnv({ BLOCKING }), BLOCKING).toThrow(`BLOCKING must be on or off. Got "${BLOCKING}".`);
      expect(() => blockingFromEnv({ BLOCKING, DEMO_MODE: "1" }), BLOCKING).toThrow("BLOCKING must be on or off");
    }
  });

  it("in production, needs a public key unless it is off or in the demo", () => {
    expect(() => blockingFromEnv(production)).toThrow("BLOCKING_PUBLIC_KEY is not set");
    expect(() => blockingFromEnv({ ...production, BLOCKING: "on" })).toThrow("BLOCKING_PUBLIC_KEY is not set");
    expect(blockingFromEnv({ ...production, BLOCKING: "off" })).toEqual({ on: false, why: "off" });
    const demo = { ...production, DEMO_MODE: "1", RESEND_API_KEY: "re_x", RESEND_FROM_EMAIL: "demo@example.com" };
    expect(blockingFromEnv(demo)).toEqual({ on: false, why: "demo" });
    expect(blockingFromEnv({ ...demo, BLOCKING_PUBLIC_KEY: "not a key" })).toEqual({ on: false, why: "demo" });
    const pair = testPair();
    expect(blockingFromEnv({ ...production, BLOCKING_PUBLIC_KEY: pair.publicKey })).toMatchObject({
      on: true,
      development: false,
      key: { id: expect.stringMatching(/^[0-9a-f]{16}$/) },
    });
  });

  it("refuses a value that is not an X25519 public key, in production or not", () => {
    const ed25519 = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).toString("base64");
    const privateDer = testPair().privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
    for (const value of ["not a key", ed25519, privateDer, Buffer.alloc(32, 7).toString("base64")]) {
      for (const env of [{}, production]) {
        expect(() => blockingFromEnv({ ...env, BLOCKING_PUBLIC_KEY: value })).toThrow(
          "BLOCKING_PUBLIC_KEY must be an X25519 public key",
        );
      }
    }
  });
});

/** Starts the API and resolves with what it printed, once it printed `until` or exited. */
function start(env: Record<string, string>, until: RegExp): Promise<{ output: string; code: number | null }> {
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: API,
    env: { ...process.env, PORT: "0", ...env },
  });
  let output = "";
  return new Promise((resolve) => {
    const read = (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (until.test(output)) child.kill();
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("close", (code) => resolve({ output, code }));
  });
}

describe("the API at startup (C136)", () => {
  it("refuses to start in production with blocking on and no public key, and on a value other than on or off", async () => {
    const cases = [
      [{ NODE_ENV: "production", BLOCKING_PUBLIC_KEY: "" }, "BLOCKING is on and BLOCKING_PUBLIC_KEY is not set."],
      [{ BLOCKING: "maybe" }, 'BLOCKING must be on or off. Got "maybe".'],
    ] as const;
    for (const [env, message] of cases) {
      const { output, code } = await start(env, /^blocking: .*$/m);
      expect(output).toContain(message);
      expect(output).not.toContain("listening on port");
      expect(code).not.toBe(0);
    }
  }, 60_000);

  it("says which key seals, and warns when it is the development pair", async () => {
    const pair = testPair();
    const settings = blockingFromEnv({ BLOCKING_PUBLIC_KEY: pair.publicKey });
    const own = await start({ BLOCKING_PUBLIC_KEY: pair.publicKey }, /^blocking: .*$/m);
    expect(own.output).toContain(`blocking: on (key ${settings.on && settings.key.id})`);
    const dev = await start({ BLOCKING_PUBLIC_KEY: "" }, /^blocking: .*$/m);
    expect(dev.output).toMatch(/blocking: on with the development key [0-9a-f]{16}, whose private half is in the source/);
    expect((await start({ BLOCKING: "off" }, /^blocking: .*$/m)).output).toContain("blocking: off");
  }, 60_000);
});
