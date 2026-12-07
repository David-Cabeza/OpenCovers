import { createHash, randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { idempotencyKeys, venueLogos } from "../db/schema";
import { demoMode } from "../demo/settings";
import { claimKey } from "./idempotency";
import { LOGO_MAX_BYTES, LOGO_MAX_PIXELS, LOGO_MIN_PIXELS, LOGO_TYPES, type LogoImage, type LogoType } from "./logo-image";
import type { Db, DbTx } from "./venue";

// A venue's uploaded logo (ADR-0042, C117, C119, C121). Only the staff session of a venue admin reaches these writes.

/** What a write stored, the `logo` of the answer without its address. */
interface StoredLogo {
  version: number;
  contentType: LogoType;
  width: number;
  height: number;
  byteSize: number;
  sha256: string;
}

export interface VenueLogo extends StoredLogo {
  /** The public address of C120 on the widget origin, or null on an instance that has none. */
  url: string | null;
  source: "upload";
}

export interface LogoUpload {
  uploadAvailable: boolean;
  unavailableReason: "demo" | "no_widget_host" | "no_report_contact" | null;
  maxBytes: number;
  minPixels: number;
  maxPixels: number;
  types: readonly LogoType[];
  reportContact: string | null;
}

const SET = "logo_set";
const REMOVE = "logo_remove";

/**
 * Whether this instance takes uploads (C119). One reason is given, the first that holds: the hosted demo refuses
 * whatever else is set, an instance with no widget origin has no address to serve the logo at, and one with no
 * `LOGO_TAKEDOWN_CONTACT` has no way for anyone to report it.
 */
export function logoUpload(widgetOrigin: string | null, env: Record<string, string | undefined> = process.env): LogoUpload {
  const reportContact = env.LOGO_TAKEDOWN_CONTACT?.trim() || null;
  const unavailableReason = demoMode(env)
    ? "demo"
    : widgetOrigin === null
      ? "no_widget_host"
      : reportContact === null
        ? "no_report_contact"
        : null;
  return {
    uploadAvailable: unavailableReason === null,
    unavailableReason,
    maxBytes: LOGO_MAX_BYTES,
    minPixels: LOGO_MIN_PIXELS,
    maxPixels: LOGO_MAX_PIXELS,
    types: LOGO_TYPES,
    reportContact,
  };
}

function described(publicId: string, stored: StoredLogo, widgetOrigin: string | null): VenueLogo {
  const file = `${stored.sha256}.${stored.contentType === "image/png" ? "png" : "jpg"}`;
  return { url: widgetOrigin && `${widgetOrigin}/w/logo/${publicId}/${file}`, ...stored, source: "upload" };
}

const columns = {
  publicId: venueLogos.publicId,
  version: venueLogos.version,
  contentType: venueLogos.contentType,
  width: venueLogos.width,
  height: venueLogos.height,
  byteSize: venueLogos.byteSize,
  sha256: venueLogos.sha256,
};

async function row(db: Db | DbTx, venueId: string) {
  return (await db.select(columns).from(venueLogos).where(eq(venueLogos.venueId, venueId)))[0];
}

/** The venue's logo, or null when it has none: never uploaded, or removed. */
export async function getLogo(db: Db, venueId: string, widgetOrigin: string | null): Promise<VenueLogo | null> {
  const r = await row(db, venueId);
  if (!r || r.sha256 === null) return null;
  const { publicId, ...stored } = r;
  return described(publicId, stored as StoredLogo, widgetOrigin);
}

/** One logo write of a venue at a time, taken before the idempotency key. */
async function lockLogo(tx: DbTx, venueId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`logo:${venueId}`}, 0))`);
}

type KeyMisuse = { ok: false; code: "invalid_request" };

/**
 * Stores an image read by `readLogo`. The same bytes as the stored ones change nothing. A repeat of a key returns the
 * first answer: the logo keeps no history, so the key holds what that answer described.
 */
export async function setLogo(
  db: Db,
  venueId: string,
  key: string,
  image: LogoImage,
  widgetOrigin: string | null,
): Promise<{ ok: true; logo: VenueLogo } | KeyMisuse> {
  return db.transaction(async (tx) => {
    await lockLogo(tx, venueId);
    const replay = await claimKey(tx, venueId, key);
    const current = await row(tx, venueId);
    if (replay) {
      if (replay.kind !== SET || !current) return { ok: false, code: "invalid_request" } as const;
      const first = { ...JSON.parse(replay.reservationId), version: replay.version } as StoredLogo;
      return { ok: true, logo: described(current.publicId, first, widgetOrigin) } as const;
    }
    const publicId = current?.publicId ?? randomBytes(16).toString("base64url");
    const sha256 = createHash("sha256").update(image.bytes).digest("hex");
    const { contentType, width, height } = image;
    const stored: StoredLogo = { version: current?.version ?? 0, contentType, width, height, byteSize: image.bytes.length, sha256 };
    if (current?.sha256 !== sha256) {
      stored.version += 1;
      const values = { ...stored, bytes: image.bytes, updatedAt: new Date() };
      await tx
        .insert(venueLogos)
        .values({ venueId, publicId, ...values })
        .onConflictDoUpdate({ target: venueLogos.venueId, set: values });
    }
    const { version, ...answer } = stored;
    await tx.insert(idempotencyKeys).values({ key, venueId, reservationId: JSON.stringify(answer), kind: SET, version });
    return { ok: true, logo: described(publicId, stored, widgetOrigin) } as const;
  });
}

/** Deletes the stored bytes and raises the version. The row stays, so the version never goes back. */
async function emptyLogo(tx: DbTx, venueId: string, version: number) {
  const empty = { bytes: null, contentType: null, sha256: null, width: null, height: null, byteSize: null };
  await tx.update(venueLogos).set({ ...empty, version, updatedAt: new Date() }).where(eq(venueLogos.venueId, venueId));
}

/** Empties the logo and raises its version. A venue with no logo changes nothing. `version` is 0 when none ever was. */
export async function removeLogo(db: Db, venueId: string, key: string): Promise<{ ok: true; version: number } | KeyMisuse> {
  return db.transaction(async (tx) => {
    await lockLogo(tx, venueId);
    const replay = await claimKey(tx, venueId, key);
    if (replay) {
      if (replay.kind !== REMOVE) return { ok: false, code: "invalid_request" } as const;
      return { ok: true, version: replay.version } as const;
    }
    const current = await row(tx, venueId);
    let version = current?.version ?? 0;
    if (current?.sha256) {
      version += 1;
      await emptyLogo(tx, venueId, version);
    }
    await tx.insert(idempotencyKeys).values({ key, venueId, reservationId: "logo", kind: REMOVE, version });
    return { ok: true, version } as const;
  });
}

/**
 * The operator's takedown by public id (C122). False when no logo has that id or it is already gone, and then
 * nothing changes. The venue may upload again.
 */
export async function takeDownLogo(db: Db, publicId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [found] = await tx.select({ venueId: venueLogos.venueId }).from(venueLogos).where(eq(venueLogos.publicId, publicId));
    if (!found) return false;
    await lockLogo(tx, found.venueId);
    const current = await row(tx, found.venueId);
    if (!current?.sha256) return false;
    await emptyLogo(tx, found.venueId, current.version + 1);
    return true;
  });
}
