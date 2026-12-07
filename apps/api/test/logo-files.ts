// Image files for the logo tests (ADR-0042, C118), built by hand so no image library is needed.
import { crc32, deflateSync, inflateSync } from "node:zlib";

export function pngChunk(type: string, data: Buffer | string = Buffer.alloc(0)): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), Buffer.from(data)]);
  const out = Buffer.alloc(4 + body.length + 4);
  out.writeUInt32BE(body.length - 4, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), 4 + body.length);
  return out;
}

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function ihdr(width: number, height: number, colorType = 2, depth = 8): Buffer {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = depth;
  data[9] = colorType;
  return pngChunk("IHDR", data);
}

/** The IDAT of an RGB image of `width` by `height`, each row a gradient with filter 0. */
export function idat(width: number, height: number, seed = 0): Buffer {
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width * 3; x++) raw[y * (1 + width * 3) + 1 + x] = (x + y + seed) & 0xff;
  }
  return pngChunk("IDAT", deflateSync(raw));
}

/** A whole RGB PNG. `extra` goes between IHDR and IDAT, `trailer` after IEND. */
export function png(width: number, height: number, options: { extra?: Buffer[]; seed?: number; trailer?: Buffer } = {}) {
  return Buffer.concat([
    PNG_SIGNATURE,
    ihdr(width, height),
    ...(options.extra ?? []),
    idat(width, height, options.seed),
    pngChunk("IEND"),
    options.trailer ?? Buffer.alloc(0),
  ]);
}

/** The chunk types of a PNG, in order. */
export function pngChunks(file: Buffer): string[] {
  const types: string[] = [];
  for (let at = 8; at + 8 <= file.length; ) {
    const length = file.readUInt32BE(at);
    types.push(file.toString("latin1", at + 4, at + 8));
    at += 12 + length;
  }
  return types;
}

/** Inflates the IDAT data of an RGB 8-bit PNG and says how many pixels it holds. */
export function decodedPixels(file: Buffer): { width: number; height: number; rows: number } {
  const parts: Buffer[] = [];
  for (let at = 8; at + 8 <= file.length; ) {
    const length = file.readUInt32BE(at);
    if (file.toString("latin1", at + 4, at + 8) === "IDAT") parts.push(file.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const width = file.readUInt32BE(16);
  const height = file.readUInt32BE(20);
  const raw = inflateSync(Buffer.concat(parts));
  return { width, height, rows: raw.length / (1 + width * 3) };
}

/**
 * A baseline JPEG of 96 by 80 pixels from ffmpeg (`-f lavfi -i testsrc=size=96x80 -frames:v 1 -q:v 20`). It holds
 * APP0 (JFIF), a COM with the encoder's name, DQT, DHT, SOF0, SOS and EOI.
 */
export const JPEG = Buffer.from(
  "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",
  "base64",
);

/** A JPEG segment: the marker, the two-byte length and the data. */
export function jpegSegment(marker: number, data: Buffer | string): Buffer {
  const body = Buffer.from(data);
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

/** The JPEG with `segments` right after SOI, and `trailer` after EOI. */
export function jpegWith(segments: Buffer[], trailer = Buffer.alloc(0)): Buffer {
  return Buffer.concat([JPEG.subarray(0, 2), ...segments, JPEG.subarray(2), trailer]);
}

/** The JPEG as the engine stores it: the encoder's COM segment is not kept. */
export function jpegStored(): Buffer {
  const at = JPEG.indexOf(Buffer.from([0xff, 0xfe]));
  return Buffer.concat([JPEG.subarray(0, at), JPEG.subarray(at + 2 + JPEG.readUInt16BE(at + 2))]);
}

/** The JPEG with the size in its SOF0 replaced. */
export function jpegSized(width: number, height: number): Buffer {
  const file = Buffer.from(JPEG);
  const at = file.indexOf(Buffer.from([0xff, 0xc0]));
  file.writeUInt16BE(height, at + 5);
  file.writeUInt16BE(width, at + 7);
  return file;
}

/** The markers of a JPEG's segments outside the scan data, in order. */
export function jpegMarkers(file: Buffer): number[] {
  const markers: number[] = [];
  let at = 2;
  while (at + 2 <= file.length) {
    const marker = file[at + 1]!;
    markers.push(marker);
    if (marker === 0xd9) break;
    at += 2 + file.readUInt16BE(at + 2);
    if (marker === 0xda) {
      // Past the scan data: a marker is 0xFF followed by neither a stuffed zero nor a restart.
      while (!(file[at] === 0xff && file[at + 1] !== 0 && !(file[at + 1]! >= 0xd0 && file[at + 1]! <= 0xd7))) at++;
    }
  }
  return markers;
}
