// ADR-0047, "The test that keeps the table true" (C137, C139): every table and column of the schema and of the
// database has a decision in EXPORT_PLAN, and the export of venue A holds every exported column, nothing of venue B and
// no secret.
import { createHash } from "node:crypto";
import { getTableColumns, sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import * as t from "../src/db/schema";
import { EXPORT_PLAN, SCHEMA_TABLES, startVenueExport } from "../src/lib/export";
import { recordMembershipAudit } from "../src/lib/membership-audit";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const camel = (name: string) => name.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
const RENAMED: Record<string, string> = { "events.seq": "id", "membership_audit.seq": "id", "venue_logos.bytes": "data" };
const keyOf = (table: string, column: string) => RENAMED[`${table}.${column}`] ?? camel(column);

const exported = Object.entries(EXPORT_PLAN).flatMap(([table, entry]) => (entry.decision === "exported" ? [{ table, ...entry }] : []));

describe("schema", () => {
  it("decides every table of db/schema.ts, and names no table that is gone", () => {
    const declared = [...SCHEMA_TABLES.keys()].sort();
    const planned = Object.keys(EXPORT_PLAN).sort();
    for (const table of declared) {
      expect(EXPORT_PLAN[table], `table ${table} has no entry: decide it in EXPORT_PLAN (lib/export.ts) and in ADR-0047`).toBeDefined();
    }
    for (const table of planned) expect(declared, `EXPORT_PLAN names ${table}, which db/schema.ts does not declare`).toContain(table);
    expect(declared).toHaveLength(40);
  });

  it("decides every column of an exported table, once", () => {
    for (const { table, columns, omit } of exported) {
      const declared = getTableConfig(SCHEMA_TABLES.get(table)!).columns.map((c) => c.name);
      for (const column of declared) {
        const decided = columns.includes(column) || Object.hasOwn(omit, column);
        expect(decided, `column ${table}.${column} has no decision: export it or omit it with a reason in EXPORT_PLAN (lib/export.ts) and in ADR-0047`).toBe(true);
      }
      for (const column of [...columns, ...Object.keys(omit)]) {
        expect(declared, `EXPORT_PLAN names ${table}.${column}, which db/schema.ts does not declare`).toContain(column);
      }
      for (const column of columns) expect(Object.hasOwn(omit, column), `${table}.${column} is both exported and omitted`).toBe(false);
      for (const [column, reason] of Object.entries(omit)) expect(reason.trim(), `${table}.${column} is omitted with no reason`).not.toBe("");
    }
  });
});

describe("database", () => {
  beforeAll(() => migrateDb());

  it("holds the same tables and columns as db/schema.ts after the migrations", async () => {
    const { rows } = await db.execute<{ table_name: string; column_name: string }>(sql`
      select table_name, column_name from information_schema.columns
      where table_schema = 'public' order by table_name, column_name`);
    const inDatabase = new Map<string, string[]>();
    for (const { table_name, column_name } of rows) inDatabase.set(table_name, [...(inDatabase.get(table_name) ?? []), column_name]);
    expect([...inDatabase.keys()].sort()).toEqual([...SCHEMA_TABLES.keys()].sort());
    for (const [table, pgTable] of SCHEMA_TABLES) {
      const declared = Object.values(getTableColumns(pgTable)).map((c) => c.name).sort();
      expect(inDatabase.get(table), `columns of ${table} in the database and in db/schema.ts`).toEqual(declared);
    }
  });
});

// ---- Behaviour: a fixture fills every exported table for two venues, with a sentinel in every free text column ----

const S = (v: string, name: string) => `SENT_${v}_${name}`;
const hex = (char: string) => char.repeat(64);
const SHARED_USER = "SENT_shared_user";
const KEY_BOTH = "SECRET_raw_key_both";
const KEY_STAR = "SECRET_raw_key_star";
const SEALED = Buffer.from("SECRET_sealed_bytes_of_a_blocked_row");
const MAIL_KEY = "5ec2e700-0000-4000-8000-000000000060";
const SECRETS = [
  MAIL_KEY,
  "SECRET_mail_error",
  "SECRET_resend",
  "SECRET_webhook",
  "SECRET_invitation_hash",
  "SECRET_session_token",
  "SECRET_password",
  "SECRET_oauth_token",
  "SECRET_raw_key",
  sha(KEY_BOTH),
  sha(KEY_STAR),
  sha(S("A", "key")),
  hex("5"),
  hex("6"),
  hex("7"),
  SEALED.toString("base64"),
  SEALED.toString("hex"),
  SEALED.toString("utf8"),
];

async function user(id: string, email: string) {
  const now = new Date();
  await db.insert(t.user).values({ id, name: `${id}_name`, email, emailVerified: true, createdAt: now, updatedAt: now });
}

async function fill(v: "A" | "B") {
  const venueId = S(v, "venue");
  const hexId = v === "A" ? "a" : "b";
  const start = new Date("2027-01-15T19:00:00Z");
  const end = new Date("2027-01-15T21:00:00Z");
  await db.insert(t.venues).values({
    id: venueId, name: S(v, "name"), timezone: "Europe/Madrid", noticeAddress: S(v, "notice"), emailConfirmedBy: S(v, "confirmed_by"),
    emailConfirmedAt: start, emailConfirmedDigest: S(v, "digest"), emailConfirmedTemplate: S(v, "template"), resendApiKey: `SECRET_resend_${v}`,
    fromEmail: `${S(v, "from")}@example.com`, phoneCountry: "ES", publicStreet: S(v, "street"), publicLocality: S(v, "locality"),
    publicPostalCode: S(v, "postal"), publicRegion: S(v, "region"), publicCountry: "ES", publicPhone: S(v, "phone"),
    publicWebsiteUrl: `https://${S(v, "web")}.example`, publicBookingUrl: `https://${S(v, "book")}.example`, publicCuisine: S(v, "cuisine"),
    publicPriceRange: S(v, "price"),
  });
  await db.insert(t.venueOnlineBooking).values({
    venueId, bookingKey: `pk_${`SENT_${v}_bk`.padEnd(22, "x")}`, privacyNoticeUrl: `https://${S(v, "privacy")}.example/p`,
    controllerName: S(v, "controller"), controllerContact: S(v, "controller_contact"),
  });
  const logo = Buffer.from(S(v, "logo_bytes"));
  await db.insert(t.venueLogos).values({
    venueId, publicId: `SENT_${v}_logo`.padEnd(22, "x"), bytes: logo, contentType: "image/png", sha256: sha(logo.toString()),
    width: 64, height: 64, byteSize: logo.length, version: 1,
  });
  await db.insert(t.services).values({ venueId, name: S(v, "service"), openStart: "12:00", openEnd: "16:00" });
  await db.insert(t.tables).values({ venueId, id: S(v, "table"), name: S(v, "table_name"), seats: 4, zone: S(v, "zone"), shape: S(v, "shape") });
  await db.insert(t.floorItems).values({ id: S(v, "floor"), venueId, type: S(v, "floor_type"), label: S(v, "label") });
  await user(S(v, "user"), `${S(v, "user")}@example.com`);
  await db.insert(t.venueMemberships).values([
    { userId: SHARED_USER, venueId, role: v === "A" ? "admin" : "read" },
    { userId: S(v, "user"), venueId, role: "write" },
  ]);
  await db.insert(t.invitations).values({
    id: S(v, "invitation"), venueId, role: "write", email: `${S(v, "invitee")}@example.com`, tokenHash: `SECRET_invitation_hash_${v}`,
    invitedBy: S(v, "user"), expiresAt: end,
  });
  await db.insert(t.apiKeys).values({ hash: sha(S(v, "key")), principal: S(v, "key_principal"), role: "write", createdBy: S(v, "user") });
  await db.insert(t.grants).values([
    { keyHash: sha(S(v, "key")), venueId, grantedBy: S(v, "user") },
    { keyHash: sha(KEY_BOTH), venueId, grantedBy: v === "A" ? SHARED_USER : S(v, "user") },
  ]);
  await db.insert(t.webhookEndpoints).values({
    id: S(v, "webhook"), venueId, url: `https://${S(v, "hook")}.example/h`, secret: `SECRET_webhook_${v}`, lastEventId: 0,
    lastError: S(v, "last_error"), createdBy: S(v, "user"),
  });
  await db.insert(t.guests).values({
    id: S(v, "guest"), venueId, email: `${S(v, "guest")}@example.com`, phone: S(v, "guest_phone"), name: S(v, "guest_name"),
    mergedInto: S(v, "merged_into"), lastVisitAt: start,
  });
  await db.insert(t.guestAudit).values({
    venueId, guestId: S(v, "guest"), action: "merged", principal: S(v, "audit_principal"), targetGuestId: S(v, "target"),
    priorState: { email: S(v, "prior_email"), phone: null, name: S(v, "prior_name"), lastVisitAt: start.toISOString() },
    reservationIds: [S(v, "reservation")],
  });
  await db.insert(t.reservations).values({
    id: S(v, "reservation"), venueId, date: "2027-01-15", service: S(v, "service"), zone: S(v, "zone"), startsAt: start, endsAt: end,
    partySize: 2, status: "booked", bookedVia: S(v, "via"), basis: S(v, "basis"), ownerPrincipal: S(v, "owner"), guestName: S(v, "res_guest"),
    guestContact: S(v, "contact"), guestId: S(v, "guest"), commentary: S(v, "commentary"),
    dietary: { allergens: ["peanuts"], diets: [], note: S(v, "dietary_note"), recordedAt: start.toISOString(), recordedBy: S(v, "recorder") } as never,
    guestLocale: "es",
  });
  await db.insert(t.tableAllocations).values({ reservationId: S(v, "reservation"), venueId, tableId: S(v, "table"), startsAt: start, endsAt: end });
  await db.insert(t.waitlist).values({
    id: S(v, "waitlist"), venueId, partySize: 2, zone: S(v, "wl_zone"), guestName: S(v, "wl_name"), guestContact: S(v, "wl_contact"),
    status: "seated", reservationId: S(v, "wl_reservation"),
  });
  await db.insert(t.guestBlocklist).values({
    id: S(v, "blocklist"), venueId, kind: "email", keyId: hexId.repeat(16), hash: hex("5"), reason: "other", createdBy: S(v, "blocker"),
  });
  await db.insert(t.tombstones).values({ reservationId: S(v, "tombstone"), venueId, hash: S(v, "tombstone_hash") });
  await db.insert(t.sentEmails).values({ id: S(v, "sent"), venueId, reservationId: S(v, "reservation"), kind: S(v, "kind"), version: 1 });
  await recordMembershipAudit(db, venueId, [{ action: "invited", actorUserId: S(v, "user"), invitationId: S(v, "invitation"), role: "write" }]);
  await db.insert(t.events).values({
    venueId, seq: 1, type: S(v, "event_type"), reservationId: S(v, "reservation"), version: 1, tombstoneHash: S(v, "event_tombstone"),
    placement: { from: { date: S(v, "from") }, to: { date: S(v, "to") } } as never, channel: "staff", actor: S(v, "actor"),
  });
  // Rows the export leaves out, holding secrets.
  await db.insert(t.selfServiceLinks).values({ id: S(v, "ssl"), venueId, reservationId: S(v, "reservation"), secretHash: hex("6"), expiresAt: end });
  await db.insert(t.emailOutbox).values({
    reservationId: S(v, "reservation"), recipient: "guest", venueId, kind: "confirmation", version: 1, mailKey: MAIL_KEY,
    lastError: "SECRET_mail_error", nextAttemptAt: start, createdAt: start, expiresAt: start,
  });
  await db.insert(t.waitlistLinks).values({ id: S(v, "wll"), venueId, entryId: S(v, "waitlist"), secretHash: hex("7"), expiresAt: end });
  await db.insert(t.blockedData).values({
    id: S(v, "blocked"), venueId, subjectKind: "reservation", subjectId: S(v, "erased"), reason: "erasure", blockedAt: start,
    destroyAfter: new Date("2030-01-15T19:00:00Z"), keyId: hexId.repeat(16), sealed: SEALED,
  });
}

async function exportText(venueId: string, actor: string | null) {
  const started = await startVenueExport(db, venueId, actor, { log: () => undefined });
  if (!started.ok) throw new Error(started.code);
  let text = "";
  for await (const chunk of started.run.chunks) text += chunk;
  return { text, run: started.run };
}

describe("behaviour", () => {
  let text: string;
  let doc: Record<string, any>;

  beforeAll(async () => {
    await migrateDb();
    const all = [...SCHEMA_TABLES.keys()].map((name) => `"${name}"`).join(", ");
    await db.execute(sql.raw(`TRUNCATE TABLE ${all} RESTART IDENTITY CASCADE`));
    await user(SHARED_USER, "SENT_shared_user@example.com");
    const now = new Date();
    await db.insert(t.session).values({ id: "SENT_session", token: "SECRET_session_token", userId: SHARED_USER, expiresAt: now, createdAt: now, updatedAt: now });
    await db.insert(t.account).values({ id: "SENT_account", accountId: SHARED_USER, providerId: "credential", userId: SHARED_USER, password: "SECRET_password", createdAt: now, updatedAt: now });
    await db.insert(t.oauthClient).values({ id: "SENT_client", clientId: "SENT_client_id", redirectUris: ["https://client.example/cb"] });
    await db.insert(t.oauthAccessToken).values({ id: "SENT_token", token: "SECRET_oauth_token", clientId: "SENT_client_id", userId: SHARED_USER, scopes: [] });
    await db.insert(t.apiKeys).values([
      { hash: sha(KEY_BOTH), principal: "SENT_shared_key_principal", role: "write" },
      { hash: sha(KEY_STAR), principal: "SENT_star_key_principal", role: "admin" },
    ]);
    await db.insert(t.grants).values({ keyHash: sha(KEY_STAR), venueId: "*" });
    await fill("A");
    await fill("B");
    ({ text } = await exportText(S("A", "venue"), SHARED_USER));
    doc = JSON.parse(text);
  });

  it("wrote at least one row of venue A to every exported table", async () => {
    for (const { table } of exported) {
      const venueColumn = table === "venues" ? "id" : "venue_id";
      const filtered = getTableConfig(SCHEMA_TABLES.get(table)!).columns.some((c) => c.name === venueColumn);
      const { rows } = await db.execute<{ n: number }>(
        filtered
          ? sql`select count(*)::int as n from ${sql.identifier(table)} where ${sql.identifier(venueColumn)} = ${S("A", "venue")}`
          : sql`select count(*)::int as n from ${sql.identifier(table)}`,
      );
      expect(rows[0]!.n, `the fixture wrote no row to ${table}: add one`).toBeGreaterThan(0);
    }
  });

  it("holds every exported column of every section, and counts that match", () => {
    expect(doc.format).toBe("opencovers-venue-export");
    expect(doc.complete).toBe(true);
    for (const { table, section, columns } of exported) {
      const rows = Array.isArray(doc[section]) ? doc[section] : [doc[section]];
      expect(rows.length, `section ${section}`).toBeGreaterThan(0);
      for (const row of rows) for (const column of columns) expect(row, `${section} lacks ${table}.${column}`).toHaveProperty(keyOf(table, column));
    }
    for (const [section, n] of Object.entries(doc.counts)) expect(doc[section], section).toHaveLength(n as number);
    // Free text of A reaches the file.
    for (const value of ["SENT_A_notice", "SENT_A_dietary_note", "SENT_A_commentary", "SENT_A_last_error", "SENT_A_tombstone_hash", "SENT_A_actor"]) {
      expect(text).toContain(value);
    }
    expect(Buffer.from(doc.logo.data, "base64").toString()).toBe("SENT_A_logo_bytes");
    expect(doc.containsHealthData).toBe(true);
    expect(doc.blocked).toEqual({ rows: 1, lastDestroyAfter: "2030-01-15T19:00:00.000Z" });
    expect(doc.reservations[0].startsAt).toBe("2027-01-15T19:00:00.000Z");
  });

  it("holds nothing of venue B", () => {
    expect(text).not.toContain("SENT_B");
    expect(text).not.toContain("b".repeat(16));
  });

  it("holds no secret, no keyed hash and no sealed value", () => {
    for (const secret of SECRETS) expect(text, secret).not.toContain(secret);
  });

  it("lists a shared account with its role in A only, and a shared key with A's grant only", () => {
    const shared = doc.members.find((m: any) => m.userId === SHARED_USER);
    expect(shared).toEqual({ userId: SHARED_USER, role: "admin", name: `${SHARED_USER}_name`, email: "SENT_shared_user@example.com" });
    const principals = doc.apiKeys.map((k: any) => k.principal).sort();
    expect(principals).toEqual(["SENT_A_key_principal", "SENT_shared_key_principal"]);
    const both = doc.apiKeys.find((k: any) => k.principal === "SENT_shared_key_principal");
    expect(both).toEqual({ keyId: `key_${sha(KEY_BOTH).slice(0, 12)}`, principal: "SENT_shared_key_principal", role: "write", createdBy: null, grantedBy: SHARED_USER });
  });

  it("holds its own audit entry", () => {
    const own = doc.audit.find((e: any) => e.id === doc.auditEntryId);
    expect(own).toMatchObject({ action: "venue_exported", actorUserId: SHARED_USER, targetUserId: null, role: null });
    expect(doc.exportedBy).toBe(SHARED_USER);
  });
});
