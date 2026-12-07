import { crc32 } from "node:zlib";

// The byte reader and the metadata stripper of ADR-0042 (C118). The type comes from the bytes and the request's
// `Content-Type` must agree. The file is rebuilt from an allow-list of PNG chunks or JPEG segments, so anything not on
// it (text, EXIF, ICC profiles, comments, bytes after the end) is gone. The pixels are never decoded.

export const LOGO_MAX_BYTES = 204_800;
export const LOGO_MIN_PIXELS = 64;
export const LOGO_MAX_PIXELS = 1024;
export const LOGO_TYPES = ["image/png", "image/jpeg"] as const;
export type LogoType = (typeof LOGO_TYPES)[number];
/** The logo route of a venue. Its body is the image, and its writes are counted per venue. */
export const LOGO_PATH = /^\/v1\/venues\/([^/]+)\/online-booking\/logo$/;

export interface LogoImage {
  contentType: LogoType;
  width: number;
  height: number;
  /** The stored file: the allowed parts of the upload, in their order, and nothing after its end. */
  bytes: Buffer;
}

export type LogoRead = { ok: true; image: LogoImage } | { ok: false; code: "logo_unsupported_type" | "logo_bad_dimensions" };

const UNSUPPORTED = { ok: false, code: "logo_unsupported_type" } as const;

/** Reads an upload. `declaredType` is the request's `Content-Type` header, parameters allowed. */
export function readLogo(body: Uint8Array, declaredType: string | undefined): LogoRead {
  const declared = declaredType?.split(";")[0]!.trim().toLowerCase();
  const bytes = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  const parsed = startsWith(bytes, PNG_SIGNATURE) ? readPng(bytes) : startsWith(bytes, JPEG_START) ? readJpeg(bytes) : null;
  if (!parsed || parsed.contentType !== declared) return UNSUPPORTED;
  const sides = [parsed.width, parsed.height];
  if (sides.some((side) => side < LOGO_MIN_PIXELS || side > LOGO_MAX_PIXELS)) return { ok: false, code: "logo_bad_dimensions" };
  return { ok: true, image: parsed };
}

function startsWith(bytes: Buffer, prefix: readonly number[]): boolean {
  return bytes.length >= prefix.length && prefix.every((byte, i) => bytes[i] === byte);
}

// ---- PNG ----

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_KEPT = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND", "gAMA", "cHRM", "sRGB", "sBIT"]);
/** Bit depths each colour type allows (PNG spec, table 11.1). */
const PNG_DEPTHS: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };

function readPng(bytes: Buffer): LogoImage | null {
  const kept: Buffer[] = [bytes.subarray(0, 8)];
  let at = 8;
  let header: { width: number; height: number; colorType: number } | null = null;
  let palette = false;
  let data = false;
  while (at + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString("latin1", at + 4, at + 8);
    const end = at + 12 + length;
    if (length > 0x7fffffff || end > bytes.length || !/^[A-Za-z]{4}$/.test(type)) return null;
    if (crc32(bytes.subarray(at + 4, at + 8 + length)) !== bytes.readUInt32BE(at + 8 + length)) return null;
    const chunk = bytes.subarray(at, end);
    const content = bytes.subarray(at + 8, at + 8 + length);
    at = end;
    // IHDR comes first and once.
    if ((header === null) !== (type === "IHDR")) return null;
    if (type === "IHDR") {
      if (length !== 13) return null;
      const [depth, colorType, compression, filter, interlace] = content.subarray(8, 13);
      if (!PNG_DEPTHS[colorType!]?.includes(depth!) || compression !== 0 || filter !== 0 || interlace! > 1) return null;
      header = { width: content.readUInt32BE(0), height: content.readUInt32BE(4), colorType: colorType! };
    } else if (type === "PLTE") {
      if (data || palette || length === 0 || length % 3 !== 0) return null;
      palette = true;
    } else if (type === "IDAT") {
      data = true;
    } else if (type === "IEND") {
      if (!data || (header!.colorType === 3 && !palette)) return null;
      kept.push(chunk);
      return { contentType: "image/png", width: header!.width, height: header!.height, bytes: Buffer.concat(kept) };
    } else if (!PNG_KEPT.has(type) && isCritical(type)) {
      // A critical chunk a decoder does not know means the image cannot be read without it (PNG spec, 5.4).
      return null;
    }
    if (PNG_KEPT.has(type)) kept.push(chunk);
  }
  return null; // cut off before IEND
}

const isCritical = (type: string) => type.charCodeAt(0) < 0x61;

// ---- JPEG ----

const JPEG_START = [0xff, 0xd8, 0xff];
/** Start-of-frame markers that carry the size: every SOFn but DHT (C4), JPG (C8) and DAC (CC). */
const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
/** The image segments, APP0 and APP14. */
const JPEG_KEPT = new Set([...SOF, 0xc4, 0xcc, 0xdb, 0xdc, 0xdd, 0xe0, 0xee]);
/** APP1 to APP13, APP15 and COM: metadata, dropped. */
const JPEG_DROPPED = new Set([0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xeb, 0xec, 0xed, 0xef, 0xfe]);
const SOS = 0xda;
const EOI = 0xd9;

function readJpeg(bytes: Buffer): LogoImage | null {
  const kept: Buffer[] = [bytes.subarray(0, 2)];
  let at = 2;
  let size: { width: number; height: number } | null = null;
  let scans = 0;
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    while (bytes[at] === 0xff) at++; // fill bytes before a marker
    if (at >= bytes.length) return null;
    const marker = bytes[at]!;
    at++;
    if (marker === EOI) {
      if (!size || scans === 0) return null;
      kept.push(Buffer.from([0xff, EOI]));
      return { contentType: "image/jpeg", ...size, bytes: Buffer.concat(kept) };
    }
    if (marker !== SOS && !JPEG_KEPT.has(marker) && !JPEG_DROPPED.has(marker)) return null;
    if (at + 2 > bytes.length) return null;
    const length = bytes.readUInt16BE(at);
    const end = at + length;
    if (length < 2 || end > bytes.length) return null;
    const segment = Buffer.concat([Buffer.from([0xff, marker]), bytes.subarray(at, end)]);
    if (SOF.has(marker)) {
      // One frame: precision, height, width, then three bytes per component.
      if (size || length < 8 || length !== 8 + 3 * bytes[at + 7]!) return null;
      size = { height: bytes.readUInt16BE(at + 3), width: bytes.readUInt16BE(at + 5) };
    }
    at = end;
    if (marker === SOS) {
      if (!size) return null;
      scans++;
      const scanEnd = endOfScan(bytes, at);
      if (scanEnd === null) return null;
      kept.push(segment, bytes.subarray(at, scanEnd));
      at = scanEnd;
    } else if (JPEG_KEPT.has(marker)) {
      kept.push(segment);
    }
  }
  return null; // cut off before EOI
}

/** Where the entropy-coded data after an SOS header ends: the first marker that is not a stuffed zero or a restart. */
function endOfScan(bytes: Buffer, from: number): number | null {
  for (let at = from; at + 1 < bytes.length; at++) {
    if (bytes[at] !== 0xff) continue;
    const next = bytes[at + 1]!;
    if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
      at++;
      continue;
    }
    if (next === 0xff) continue;
    return at;
  }
  return null;
}
