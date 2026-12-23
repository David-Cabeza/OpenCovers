// ADR-0055: the Resend key a venue saves is encrypted when the operator sets a key for it.
import { inspect } from "node:util";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.RESEND_KEY_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString("base64");
  process.env.RESEND_API_KEY = "re_instance";
});

import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { venues } from "../src/db/schema";
import { mailIdentity } from "../src/demo/limits";
import { openResendKey, resendKeyringFromEnv, sealStoredResendKeys } from "../src/lib/resend-key";
import { getConfig, setConfig } from "../src/lib/venue";

const secret = (byte: number) => Buffer.alloc(32, byte).toString("base64");
const keyring = (current: number, previous?: number) =>
  resendKeyringFromEnv({ RESEND_KEY_ENCRYPTION_KEY: secret(current), RESEND_KEY_ENCRYPTION_KEY_PREVIOUS: previous ? secret(previous) : "" });
const ENV = keyring(1);

const row = async (id: string) => (await db.select().from(venues).where(eq(venues.id, id)))[0]!;
const stored = async (id: string) => (await row(id)).resendApiKey;
const addVenue = (id: string, resendApiKey: string | null = null) =>
  db.insert(venues).values({ id, timezone: "Europe/Madrid", resendApiKey });

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE TABLE idempotency_keys, venues RESTART IDENTITY CASCADE`);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the variables", () => {
  it("leaves encryption off while unset", () => {
    expect(resendKeyringFromEnv({ RESEND_KEY_ENCRYPTION_KEY: "", RESEND_KEY_ENCRYPTION_KEY_PREVIOUS: "" })).toBeNull();
  });

  it.each([
    [{ RESEND_KEY_ENCRYPTION_KEY: "short" }, /RESEND_KEY_ENCRYPTION_KEY must/],
    [{ RESEND_KEY_ENCRYPTION_KEY: secret(1), RESEND_KEY_ENCRYPTION_KEY_PREVIOUS: "short" }, /PREVIOUS must/],
    [{ RESEND_KEY_ENCRYPTION_KEY_PREVIOUS: secret(1) }, /without/],
  ])("stops on %o", (env, message) => {
    expect(() => resendKeyringFromEnv(env)).toThrow(message);
  });
});

describe("a venue's key", () => {
  it("is stored encrypted and sends as typed, through later saves", async () => {
    await addVenue("a");

    await setConfig(db, "a", { resendApiKey: "re_secret" });
    await setConfig(db, "a", { fromEmail: "venue@example.invalid" });

    expect(await stored("a")).toMatch(/^enc:v1:/);
    expect(await stored("a")).not.toContain("re_secret");
    expect((await mailIdentity(db, "a", await row("a"))).apiKey).toBe("re_secret");
    expect(await getConfig(db, "a")).toMatchObject({ resendConfigured: true, mailSender: "none" });
  });

  it("is cleared by an empty string", async () => {
    await addVenue("a");
    await setConfig(db, "a", { resendApiKey: "re_secret" });

    await setConfig(db, "a", { resendApiKey: "" });

    expect(await stored("a")).toBeNull();
  });
});

describe("startup", () => {
  it("encrypts the keys stored in clear, once", async () => {
    await addVenue("a", "re_old");
    await addVenue("b");

    expect(await sealStoredResendKeys(db, ENV)).toEqual({ sealed: 1, unreadable: 0 });
    expect(await sealStoredResendKeys(db, ENV)).toEqual({ sealed: 0, unreadable: 0 });

    expect(openResendKey((await stored("a"))!, "a", ENV)).toEqual({ key: "re_old", under: "current" });
    expect(await stored("b")).toBeNull();
  });

  it("moves the keys of the previous secret to the new one", async () => {
    await addVenue("a", "re_old");
    await sealStoredResendKeys(db, ENV);

    expect(await sealStoredResendKeys(db, keyring(2, 1))).toEqual({ sealed: 1, unreadable: 0 });

    expect(openResendKey((await stored("a"))!, "a", keyring(2))).toEqual({ key: "re_old", under: "current" });
  });

  it("writes nothing with encryption off", async () => {
    await addVenue("a", "re_old");

    expect(await sealStoredResendKeys(db, null)).toEqual({ sealed: 0, unreadable: 0 });
    expect(await stored("a")).toBe("re_old");
  });

  it("counts and leaves a key that nothing opens, and the instance's account does not stand in", async () => {
    await addVenue("a", "re_old");
    await sealStoredResendKeys(db, keyring(3));
    const before = await stored("a");

    expect(await sealStoredResendKeys(db, ENV)).toEqual({ sealed: 0, unreadable: 1 });
    expect(await sealStoredResendKeys(db, null)).toEqual({ sealed: 0, unreadable: 1 });

    expect(await stored("a")).toBe(before);
    expect((await mailIdentity(db, "a", await row("a"))).apiKey).toBe("unreadable");
  });

  it("goes on when a row cannot be rewritten, and the log holds no key", async () => {
    await addVenue("a", "re_old");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await db.execute(sql`CREATE FUNCTION refuse_update() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''refused''; END'`);
    await db.execute(sql`CREATE TRIGGER refuse_update BEFORE UPDATE ON venues FOR EACH ROW EXECUTE FUNCTION refuse_update()`);
    try {
      expect(await sealStoredResendKeys(db, ENV)).toEqual({ sealed: 0, unreadable: 0 });
      expect(log).toHaveBeenCalledTimes(1);
      expect(inspect(log.mock.calls)).not.toContain("re_old");
    } finally {
      await db.execute(sql`DROP FUNCTION refuse_update CASCADE`);
      log.mockRestore();
    }
  });

  it("does not open a value copied from another venue", async () => {
    await addVenue("a", "re_old");
    await addVenue("b");
    await sealStoredResendKeys(db, ENV);

    expect(openResendKey((await stored("a"))!, "b", ENV)).toBeNull();
  });
});
