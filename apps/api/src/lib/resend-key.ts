import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { and, eq, isNotNull } from "drizzle-orm";
import { venues } from "../db/schema";
import { loggable } from "./loggable";
import type { Db } from "./venue";

/** A venue's own Resend key at rest (ADR-0055): `enc:v1:` and base64url of nonce, tag and ciphertext, else as typed. */
const SEALED = "enc:v1:";
const NONCE = 12;
const TAG = 16;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export interface ResendKeyring {
  current: Buffer;
  previous: Buffer | null;
}

function parseKey(name: string, value: string): Buffer {
  const bytes = BASE64.test(value) ? Buffer.from(value, "base64") : null;
  if (bytes?.length !== 32) throw new Error(`${name} must be base64 of 32 bytes. Generate one with openssl rand -base64 32.`);
  return bytes;
}

/** Null while `RESEND_KEY_ENCRYPTION_KEY` is unset: keys are stored as typed. */
export function resendKeyringFromEnv(env: NodeJS.ProcessEnv = process.env): ResendKeyring | null {
  const { RESEND_KEY_ENCRYPTION_KEY: current, RESEND_KEY_ENCRYPTION_KEY_PREVIOUS: previous } = env;
  if (!current) {
    if (previous) throw new Error("RESEND_KEY_ENCRYPTION_KEY_PREVIOUS is set without RESEND_KEY_ENCRYPTION_KEY.");
    return null;
  }
  return {
    current: parseKey("RESEND_KEY_ENCRYPTION_KEY", current),
    previous: previous ? parseKey("RESEND_KEY_ENCRYPTION_KEY_PREVIOUS", previous) : null,
  };
}

export const resendKeyring = resendKeyringFromEnv();

/** The venue id is authenticated with the key, so a value copied to another venue's row does not open. */
export function sealResendKey(key: string, venueId: string, keyring: ResendKeyring | null): string {
  if (!keyring) return key;
  const nonce = randomBytes(NONCE);
  const cipher = createCipheriv("aes-256-gcm", keyring.current, nonce).setAAD(Buffer.from(venueId));
  const body = Buffer.concat([cipher.update(key, "utf8"), cipher.final()]);
  return SEALED + Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64url");
}

function decrypt(sealed: Buffer, venueId: string, secret: Buffer): string | null {
  try {
    const decipher = createDecipheriv("aes-256-gcm", secret, sealed.subarray(0, NONCE), { authTagLength: TAG })
      .setAAD(Buffer.from(venueId))
      .setAuthTag(sealed.subarray(NONCE, NONCE + TAG));
    return decipher.update(sealed.subarray(NONCE + TAG), undefined, "utf8") + decipher.final("utf8");
  } catch {
    return null;
  }
}

/** The key as typed and what it was stored under, or null when no configured key opens it. */
export function openResendKey(
  stored: string,
  venueId: string,
  keyring: ResendKeyring | null,
): { key: string; under: "clear" | "current" | "previous" } | null {
  if (!stored.startsWith(SEALED)) return { key: stored, under: "clear" };
  const sealed = Buffer.from(stored.slice(SEALED.length), "base64url");
  for (const under of ["current", "previous"] as const) {
    const secret = keyring?.[under];
    const key = secret ? decrypt(sealed, venueId, secret) : null;
    if (key !== null) return { key, under };
  }
  return null;
}

/**
 * At startup: seals the keys stored in clear and those under the previous key, and counts the ones nothing opens.
 * A row saved while this runs keeps what was saved. A row that cannot be written stays as it was and stops nothing.
 */
export async function sealStoredResendKeys(db: Db, keyring: ResendKeyring | null) {
  const rows = await db.select({ id: venues.id, stored: venues.resendApiKey }).from(venues).where(isNotNull(venues.resendApiKey));
  let sealed = 0;
  let unreadable = 0;
  for (const { id, stored } of rows) {
    const opened = openResendKey(stored!, id, keyring);
    if (!opened) unreadable += 1;
    else if (keyring && opened.under !== "current") {
      try {
        await db
          .update(venues)
          .set({ resendApiKey: sealResendKey(opened.key, id, keyring) })
          .where(and(eq(venues.id, id), eq(venues.resendApiKey, stored!)));
        sealed += 1;
      } catch (error) {
        // The statement binds the stored value, which may be the key in clear.
        console.error("a venue Resend key could not be rewritten", loggable(error));
      }
    }
  }
  return { sealed, unreadable };
}
