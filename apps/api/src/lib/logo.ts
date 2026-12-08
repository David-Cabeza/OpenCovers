import { createHash, randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { idempotencyKeys, venueLogos } from "../db/schema";
import { demoMode } from "../demo/settings";
import { claimKey } from "./idempotency";
import { LOGO_MAX_BYTES, LOGO_MAX_PIXELS, LOGO_MIN_PIXELS, LOGO_TYPES, type LogoImage, type LogoType } from "./logo-image";
import type { Db, DbTx } from "./venue";
import { widgetOrigin, widgetServingFromEnv } from "./widget-page";

// A venue's uploaded logo (ADR-0042, C117, C119 to C122). Only the staff session of a venue admin reaches these writes.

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

const EXTENSION: Record<LogoType, "png" | "jpg"> = { "image/png": "png", "image/jpeg": "jpg" };

/** The path of C120, served on the widget origin. */
const logoPath = (publicId: string, sha256: string, type: LogoType) => `/w/logo/${publicId}/${sha256}.${EXTENSION[type]}`;

function described(publicId: string, stored: StoredLogo, widgetOrigin: string | null): VenueLogo {
  const url = widgetOrigin && `${widgetOrigin}${logoPath(publicId, stored.sha256, stored.contentType)}`;
  return { url, ...stored, source: "upload" };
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

/**
 * The logo a guest sees (C121): the upload, else the venue's own `theme.logoUrl`, else none. Only an `https` address
 * counts, so an upload on an instance whose widget origin is plain `http` (local development) leaves the theme's.
 */
export function effectiveLogoUrl(theme: { logoUrl?: string } | undefined, logo: VenueLogo | null): string | undefined {
  return [logo?.url, theme?.logoUrl].find((url): url is string => !!url && /^https:\/\/\S+$/.test(url));
}

/** The uploaded logo as a guest's widget or email reads it now, on this instance's widget origin. */
export const guestLogo = (db: Db, venueId: string) => getLogo(db, venueId, widgetOrigin(widgetServingFromEnv()));

export type LogoFile =
  | { kind: "image"; bytes: Buffer; contentType: LogoType }
  | { kind: "moved"; path: string }
  | { kind: "none" };

const PUBLIC_ID = /^[A-Za-z0-9_-]{22}$/;
const FILE = /^([0-9a-f]{64})\.(png|jpg)$/;

/**
 * What `/w/logo/{publicId}/{file}` answers (C120). The current hash with its own extension is the image. Another
 * hash moves to the current address whatever its extension, so an email sent before a PNG replaced a JPEG still
 * follows. Everything else is `none`: a name of another shape, an unknown id, a removed logo, and the current hash
 * with the other extension.
 */
export async function logoFile(db: Db, publicId: string, file: string): Promise<LogoFile> {
  const name = FILE.exec(file);
  if (!PUBLIC_ID.test(publicId) || !name) return { kind: "none" };
  const [found] = await db
    .select({ bytes: venueLogos.bytes, contentType: venueLogos.contentType, sha256: venueLogos.sha256 })
    .from(venueLogos)
    .where(eq(venueLogos.publicId, publicId));
  if (!found?.bytes || !found.sha256) return { kind: "none" };
  const contentType = found.contentType as LogoType;
  if (name[1] !== found.sha256) return { kind: "moved", path: logoPath(publicId, found.sha256, contentType) };
  return name[2] === EXTENSION[contentType] ? { kind: "image", bytes: found.bytes, contentType } : { kind: "none" };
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
