// ADR-0045: the values erasure, retention or a change clears are sealed first, and kept until the venue's blocking
// period ends (LOPDGDD art. 32). The server holds only the public key, so neither it nor a dump opens a sealed row.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
  type KeyObject,
} from "node:crypto";
import { sql } from "drizzle-orm";
import { demoSettings } from "../demo/settings";
import type { DbTx } from "./venue";
import type { BlockedReason, BlockedSubjectKind } from "../db/stored-types";
export type { BlockedReason, BlockedSubjectKind };


export interface SealingKey {
  /** The first 16 hex digits of the SHA-256 of the public key, stored with each row it seals. */
  id: string;
  publicKey: KeyObject;
}

export type Blocking =
  | { on: true; key: SealingKey; development: boolean }
  | { on: false; why: "off" | "demo" };

/**
 * The development key pair (C136). Its private half is here on purpose, as the development `BLOCKLIST_KEY` is: what
 * it seals is not protected. Production refuses to start without its own public key.
 */
const DEV_PUBLIC_KEY = "MCowBQYDK2VuAyEAuvgjC3HPMV5A++lwvchrWqctLVJlreIL10nKEUwO+jk=";
export const DEV_PRIVATE_KEY = "MC4CAQAwBQYDK2VuBCIEILiS7Bt3fNeJbU5KK2k3wWl1C2uJ8/4YrO1VAbjIt5F0";

const FORMAT = 1;
const INFO = Buffer.from("opencovers blocked_data v1");
const RAW_KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** The DER head of every X25519 public key in SPKI form, before its 32 raw bytes. */
const SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");

/** The 32 raw bytes of an X25519 public key: its SPKI encoding ends with them. */
const rawPublic = (key: KeyObject) => key.export({ type: "spki", format: "der" }).subarray(-RAW_KEY_BYTES);

/** The first 16 hex digits of the SHA-256 of a public key's raw bytes, stored as `key_id` with each row it seals. */
export const keyIdOf = (publicKey: KeyObject) => createHash("sha256").update(rawPublic(publicKey)).digest("hex").slice(0, 16);

function sealingKey(name: string, value: string): SealingKey {
  let publicKey: KeyObject | null = null;
  try {
    publicKey = createPublicKey({ key: Buffer.from(value, "base64"), format: "der", type: "spki" });
  } catch {
    publicKey = null;
  }
  if (publicKey?.asymmetricKeyType !== "x25519") {
    throw new Error(
      `${name} must be an X25519 public key, base64 of its DER encoding. Generate a pair as docs/deploy.md says.`,
    );
  }
  return { id: keyIdOf(publicKey), publicKey };
}

export function blockingFromEnv(env: NodeJS.ProcessEnv = process.env): Blocking {
  const flag = env.BLOCKING;
  if (flag !== undefined && flag !== "" && flag !== "on" && flag !== "off") {
    throw new Error(`BLOCKING must be on or off. Got "${flag}".`);
  }
  // Decision 11: the demo's data is invented, so it seals nothing and needs no key.
  if (demoSettings(env).enabled) return { on: false, why: "demo" };
  if (flag === "off") return { on: false, why: "off" };
  const value = env.BLOCKING_PUBLIC_KEY;
  if (value) return { on: true, key: sealingKey("BLOCKING_PUBLIC_KEY", value), development: false };
  if (env.NODE_ENV === "production") {
    throw new Error(
      "BLOCKING is on and BLOCKING_PUBLIC_KEY is not set. Set the public key of the operator's pair, or BLOCKING=off where the law does not ask for blocking.",
    );
  }
  return { on: true, key: sealingKey("the development key", DEV_PUBLIC_KEY), development: true };
}

export const blocking = blockingFromEnv();

export function describeBlocking(settings: Blocking): string {
  if (!settings.on) return settings.why === "demo" ? "blocking: off (DEMO_MODE=1)" : "blocking: off";
  if (settings.development) {
    return `blocking: on with the development key ${settings.key.id}, whose private half is in the source, so sealed data is not protected`;
  }
  return `blocking: on (key ${settings.key.id})`;
}

export interface BlockedSubject {
  venueId: string;
  subjectKind: BlockedSubjectKind;
  subjectId: string;
  reason: BlockedReason;
}

/** The row's metadata is authenticated with its values, so a sealed copy moved to another venue or subject fails to open. */
const associated = (s: BlockedSubject) => Buffer.from(JSON.stringify([s.venueId, s.subjectKind, s.subjectId, s.reason]));

function derive(shared: Buffer, ephemeral: Buffer, recipient: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", shared, Buffer.concat([ephemeral, recipient]), INFO, 32));
}

/** An ephemeral X25519 key agreed with the public key, HKDF-SHA256, then AES-256-GCM: format, ephemeral key, iv, tag, ciphertext. */
export function sealValues(key: SealingKey, subject: BlockedSubject, values: unknown): Buffer {
  const ephemeral = generateKeyPairSync("x25519");
  const ephemeralRaw = rawPublic(ephemeral.publicKey);
  const shared = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: key.publicKey });
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", derive(shared, ephemeralRaw, rawPublic(key.publicKey)), iv);
  cipher.setAAD(associated(subject));
  const body = Buffer.concat([cipher.update(JSON.stringify(values), "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([FORMAT]), ephemeralRaw, iv, cipher.getAuthTag(), body]);
}

/** Opens one sealed row with the operator's private key. Throws when the key, the row or its metadata do not match. */
export function openSealed(privateKey: KeyObject, subject: BlockedSubject, sealed: Buffer): unknown {
  const head = 1 + RAW_KEY_BYTES + IV_BYTES + TAG_BYTES;
  if (sealed.length < head || sealed[0] !== FORMAT) throw new Error("not a sealed row of a known format");
  const ephemeralRaw = sealed.subarray(1, 1 + RAW_KEY_BYTES);
  const iv = sealed.subarray(1 + RAW_KEY_BYTES, 1 + RAW_KEY_BYTES + IV_BYTES);
  const tag = sealed.subarray(head - TAG_BYTES, head);
  const ephemeral = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, ephemeralRaw]), format: "der", type: "spki" });
  const shared = diffieHellman({ privateKey, publicKey: ephemeral });
  const decipher = createDecipheriv("aes-256-gcm", derive(shared, ephemeralRaw, rawPublic(createPublicKey(privateKey))), iv);
  decipher.setAAD(associated(subject));
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(sealed.subarray(head)), decipher.final()]).toString("utf8"));
}

/** One subject's values to seal, in a group that shares its venue, kind and reason. */
export interface SealItem {
  subjectId: string;
  values: unknown;
}

// Sealing is CPU work that PostgreSQL counts as idle time, so a statement runs between batches (ADR-0056).
const SEAL_BATCH = 1000;

/**
 * Seals each item in the caller's transaction, one row per subject, and returns the destroy date:
 * the transaction's time plus the venue's `blockingYears` at that moment (C132). Null when blocking is off, in the
 * demo, or with no items, and nothing is written. A failure throws, so the transaction that was about to clear the
 * values rolls back.
 */
export async function seal(
  tx: DbTx,
  group: Omit<BlockedSubject, "subjectId">,
  items: SealItem[],
  settings: Blocking = blocking,
): Promise<Date | null> {
  if (!settings.on || items.length === 0) return null;
  let destroyAfter: Date | null = null;
  // A later batch takes the first one's date: `blocking_years` can change between two statements.
  let until: string | null = null;
  for (let at = 0; at < items.length; at += SEAL_BATCH) {
    const batch = items.slice(at, at + SEAL_BATCH);
    const ids = batch.map(() => randomUUID());
    const subjectIds = batch.map((i) => i.subjectId);
    const sealed = batch.map((i) => sealValues(settings.key, { ...group, subjectId: i.subjectId }, i.values));
    const { rows }: { rows: { destroy_after: Date; until: string }[] } = await tx.execute(sql`
      insert into blocked_data (id, venue_id, subject_kind, subject_id, reason, blocked_at, destroy_after, key_id, sealed)
      select s.id, v.id, ${group.subjectKind}, s.subject_id, ${group.reason}, now(),
        coalesce(${until}::timestamptz, now() + make_interval(years => v.blocking_years)), ${settings.key.id}, s.sealed
      from venues v,
        unnest(${sql.param(ids)}::text[], ${sql.param(subjectIds)}::text[], ${sql.param(sealed)}::bytea[]) as s(id, subject_id, sealed)
      where v.id = ${group.venueId}
      returning destroy_after, destroy_after::text as until`);
    if (rows.length !== batch.length) throw new Error(`no venue ${group.venueId} to seal for`);
    destroyAfter = new Date(rows[0].destroy_after);
    until = rows[0].until;
  }
  return destroyAfter;
}

/** The later of two destroy dates, where null is "nothing sealed". */
export const laterOf = (a: Date | null, b: Date | null): Date | null => (!a ? b : !b ? a : a > b ? a : b);
