// C133 (ADR-0045): an admin's staff session sets how many years a venue keeps sealed guest data, from 1 to 6.
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { blockedData, membershipAudit, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { auth } from "../src/lib/auth";
import { blockingFromEnv, seal } from "../src/lib/blocking";
import { addMembership } from "../src/lib/memberships";
import { createVenue } from "../src/lib/venue";
import { invalidBodyError } from "../src/lib/errors";

beforeAll(async () => {
  await migrateDb();
  await db.execute(
    sql`TRUNCATE TABLE idempotency_keys, account, session, verification, "user", venue_memberships, membership_audit, blocked_data, grants, api_keys, venues RESTART IDENTITY CASCADE`,
  );
});

type Headers = Record<string, string>;
let seq = 0;

async function account() {
  const n = ++seq;
  const res = await auth.api.signUpEmail({
    body: { name: `Staff ${n}`, email: `blocking-${n}@example.com`, password: "password123" },
    asResponse: true,
  });
  return { userId: (await res.json()).user.id as string, headers: { cookie: res.headers.get("set-cookie")! } };
}

async function makeVenue() {
  const owner = await account();
  const { id } = await createVenue(db, owner.userId, { id: `seal-${++seq}`, name: "Casa", timezone: "Europe/Madrid" });
  const keys = {} as Record<"admin" | "write" | "read", Headers>;
  const sessions = {} as Record<"write" | "read", Headers>;
  for (const role of ["admin", "write", "read"] as const) {
    await addKey(db, `${role}-${id}`, `${role}-${id}`, [id], role);
    keys[role] = { apikey: `${role}-${id}` };
  }
  for (const role of ["write", "read"] as const) {
    const member = await account();
    await addMembership(db, member.userId, id, role);
    sessions[role] = member.headers;
  }
  return { id, keys, sessions, staff: owner.headers };
}

type Venue = Awaited<ReturnType<typeof makeVenue>>;

const config = async (v: Venue, who: Headers) =>
  (await app.request(`/v1/venues/${v.id}/config`, { headers: who })).json();

const put = async (v: Venue, who: Headers, body: unknown) => {
  const res = await app.request(`/v1/venues/${v.id}/config`, {
    method: "PUT",
    headers: { ...who, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

const stored = async (venueId: string) => (await db.select().from(venues).where(eq(venues.id, venueId)))[0];

const refusal = (status: number, code: string) => ({ status, body: { code, message: code, retryable: false } });
const invalidField = (path: string) => ({ status: 400, body: invalidBodyError([{ path, problem: "invalid" }]) });

describe("blockingYears in the venue config (C133)", () => {
  it("reads 3 for a new venue to every role and a session, and says the engine accepts it", async () => {
    const v = await makeVenue();
    for (const who of [v.staff, v.keys.admin, v.keys.write, v.keys.read, v.sessions.write, v.sessions.read]) {
      expect(await config(v, who)).toMatchObject({ blockingYears: 3, capabilities: { acceptsBlockingYears: true } });
    }
  });

  it("takes 1 to 6 from a staff admin, keeps the value when omitted, and writes no audit row", async () => {
    const v = await makeVenue();
    for (const blockingYears of [1, 6, 4]) {
      expect(await put(v, v.staff, { blockingYears })).toMatchObject({ status: 200, body: { blockingYears } });
      expect((await stored(v.id)).blockingYears).toBe(blockingYears);
    }
    expect(await put(v, v.staff, { leadTimeMinutes: 20 })).toMatchObject({ status: 200, body: { blockingYears: 4 } });
    expect(await config(v, v.keys.read)).toMatchObject({ blockingYears: 4, leadTimeMinutes: 20 });
    expect(await db.select().from(membershipAudit).where(eq(membershipAudit.venueId, v.id))).toEqual([]);
  });

  it("refuses a value out of range or not an integer, and saves nothing of that body", async () => {
    const v = await makeVenue();
    for (const blockingYears of [0, 7, -3, 2.5, "3", "4", null, true, [3], { years: 3 }]) {
      for (const who of [v.staff, v.keys.admin]) {
        expect(await put(v, who, { blockingYears, leadTimeMinutes: 45 }), JSON.stringify(blockingYears)).toEqual(
          invalidField("blockingYears"),
        );
      }
    }
    expect(await stored(v.id)).toMatchObject({ blockingYears: 3, leadTimeMinutes: 0 });
  });

  it("refuses a change by an admin key and saves nothing, and lets the key echo the stored value", async () => {
    const v = await makeVenue();
    for (const blockingYears of [1, 2, 4, 6]) {
      expect(await put(v, v.keys.admin, { blockingYears, leadTimeMinutes: 45 })).toEqual(refusal(403, "forbidden"));
    }
    expect(await stored(v.id)).toMatchObject({ blockingYears: 3, leadTimeMinutes: 0 });
    const read = await config(v, v.keys.admin);
    expect(await put(v, v.keys.admin, { ...read, leadTimeMinutes: 45 })).toMatchObject({
      status: 200,
      body: { blockingYears: 3, leadTimeMinutes: 45 },
    });
    // The echo of a value read before staff replaced it is a change, so it does not put the old value back.
    expect((await put(v, v.staff, { blockingYears: 5 })).status).toBe(200);
    expect(await put(v, v.keys.admin, { ...read })).toEqual(refusal(403, "forbidden"));
    expect((await stored(v.id)).blockingYears).toBe(5);
  });

  it("refuses write and read keys and sessions, an echo included", async () => {
    const v = await makeVenue();
    for (const who of [v.keys.write, v.keys.read, v.sessions.write, v.sessions.read]) {
      for (const blockingYears of [3, 1]) {
        expect(await put(v, who, { blockingYears })).toEqual(refusal(403, "forbidden"));
      }
    }
    expect((await stored(v.id)).blockingYears).toBe(3);
  });

  it("changes only this venue, and only what is sealed after the save", async () => {
    const v = await makeVenue();
    const other = await makeVenue();
    const settings = blockingFromEnv({});
    const sealOne = (subjectId: string) =>
      db.transaction((tx) => seal(tx, { venueId: v.id, subjectKind: "guest", reason: "retention" }, [{ subjectId, values: {} }], settings));
    const before = await sealOne("g-before");
    expect((await put(v, v.staff, { blockingYears: 6 })).status).toBe(200);
    const after = await sealOne("g-after");
    const rows = await db.select().from(blockedData).where(eq(blockedData.venueId, v.id));
    const dates = Object.fromEntries(rows.map((r) => [r.subjectId, r.destroyAfter.getTime()]));
    expect(dates).toEqual({ "g-before": before!.getTime(), "g-after": after!.getTime() });
    const years = (r: (typeof rows)[number]) => r.destroyAfter.getUTCFullYear() - r.blockedAt.getUTCFullYear();
    expect(rows.map((r) => [r.subjectId, years(r)]).sort()).toEqual([
      ["g-after", 6],
      ["g-before", 3],
    ]);
    expect((await stored(other.id)).blockingYears).toBe(3);
  });
});
