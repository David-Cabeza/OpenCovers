// ADR-0042 step 2, over HTTP: the upload and its read (C117), the byte reader and the stripper (C118), who may write
// (C119, the parts of step 2) and the removal (C121, the parts of step 2).
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import app from "../src/app";
import { db } from "../src/db/client";
import { migrateDb } from "../src/db/migrate";
import { services, tables, venues } from "../src/db/schema";
import { addKey } from "../src/lib/api-keys";
import { auth } from "../src/lib/auth";
import { addMembership } from "../src/lib/memberships";
import {
  JPEG,
  PNG_SIGNATURE,
  decodedPixels,
  idat,
  ihdr,
  jpegMarkers,
  jpegSegment,
  jpegSized,
  jpegStored,
  jpegWith,
  png,
  pngChunk,
  pngChunks,
} from "./logo-files";

const VENUE = "logo";
const OTHER = "logo-other";
const PATH = `/v1/venues/${VENUE}/online-booking/logo`;
let counter = 0;
let admin: Who;

type Who = { cookie: string } | { apikey: string };

beforeAll(async () => {
  await migrateDb();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE TABLE account, session, verification, "user", venue_memberships, events, tombstones, idempotency_keys, table_allocations, reservations, guests, grants, api_keys, services, tables, venues RESTART IDENTITY CASCADE`,
  );
  for (const id of [VENUE, OTHER]) {
    await db.insert(venues).values({ id, name: id, timezone: "Europe/Madrid", enabled: true });
    await db.insert(services).values({ venueId: id, name: "all", openStart: "00:00", openEnd: "24:00" });
    await db.insert(tables).values({ id: "1", venueId: id, name: "1", seats: 4 });
  }
  admin = await signUp("admin");
});

async function signUp(role: "read" | "write" | "admin", venue = VENUE): Promise<Who> {
  const res = await auth.api.signUpEmail({
    body: { name: "Staff", email: `logo-${++counter}@example.com`, password: "password123" },
    asResponse: true,
  });
  const { user } = (await res.clone().json()) as { user: { id: string } };
  await addMembership(db, user.id, venue, role);
  return { cookie: res.headers.get("set-cookie")! };
}

async function put(body: BodyInit, type: string | null = "image/png", who: Who = admin, key = `k-${++counter}`, extra = {}) {
  const res = await app.request(PATH, {
    method: "PUT",
    headers: { ...who, ...(type ? { "content-type": type } : {}), "Idempotency-Key": key, ...extra },
    body,
    duplex: "half",
  } as RequestInit);
  return { status: res.status, body: (await res.json()) as any };
}

async function remove(who: Who = admin, key = `k-${++counter}`) {
  const res = await app.request(PATH, { method: "DELETE", headers: { ...who, "Idempotency-Key": key } });
  return { status: res.status, body: (await res.json()) as any };
}

async function settings(venue = VENUE) {
  const res = await app.request(`/v1/venues/${venue}/online-booking`, { headers: admin as Record<string, string> });
  expect(res.status).toBe(200);
  return (await res.json()) as any;
}

async function stored(): Promise<Buffer | null> {
  const rows = (await db.execute(sql`select bytes from venue_logos where venue_id = ${VENUE}`)).rows as { bytes: Buffer | null }[];
  return rows[0]?.bytes ?? null;
}

const sha = (file: Buffer) => createHash("sha256").update(file).digest("hex");

function flipped(file: Buffer, at: number): Buffer {
  const copy = Buffer.from(file);
  copy[at]! ^= 0xff;
  return copy;
}

describe("C117 an admin uploads a logo and reads it back", () => {
  it("reads logo null before any upload, and the limits of an upload", async () => {
    const read = await settings();
    expect(read.logo).toBeNull();
    expect(read.logoUpload).toEqual({
      uploadAvailable: true,
      unavailableReason: null,
      maxBytes: 204800,
      minPixels: 64,
      maxPixels: 1024,
      types: ["image/png", "image/jpeg"],
      reportContact: "abuse@example.com",
    });
  });

  it("stores a PNG as version 1 and GET /online-booking reads the same logo", async () => {
    const file = png(120, 80);
    const res = await put(file);
    expect(res.status).toBe(200);
    const publicId = /\/w\/logo\/([A-Za-z0-9_-]{22})\//.exec(res.body.logo.url)?.[1];
    expect(res.body).toEqual({
      logo: {
        url: `http://localhost:3000/w/logo/${publicId}/${sha(file)}.png`,
        version: 1,
        contentType: "image/png",
        width: 120,
        height: 80,
        byteSize: file.length,
        sha256: sha(file),
        source: "upload",
      },
    });
    expect((await settings()).logo).toEqual(res.body.logo);
    expect(await stored()).toEqual(file);
  });

  it("stores a JPEG with its size from SOF0 and the .jpg address", async () => {
    const res = await put(JPEG, "image/jpeg");
    expect(res.status).toBe(200);
    expect(res.body.logo).toMatchObject({ contentType: "image/jpeg", width: 96, height: 80, version: 1 });
    expect(res.body.logo.sha256).toBe(sha(jpegStored()));
    expect(res.body.logo.url).toMatch(new RegExp(`/${sha(jpegStored())}\\.jpg$`));
  });

  it("keeps the same bytes as one version under a new key, raises it for another image, and keeps the public id", async () => {
    const first = await put(png(64, 64));
    const again = await put(png(64, 64));
    expect(again.body).toEqual(first.body);
    const other = await put(png(64, 64, { seed: 1 }));
    expect(other.body.logo.version).toBe(2);
    expect(other.body.logo.url.split("/").slice(0, -1)).toEqual(first.body.logo.url.split("/").slice(0, -1));
    expect((await settings()).logo).toEqual(other.body.logo);
  });

  it("answers a repeated key with its first answer, even after a later image", async () => {
    const first = await put(png(64, 64), "image/png", admin, "same-key");
    await put(png(64, 64, { seed: 2 }));
    const replay = await put(png(64, 64, { seed: 3 }), "image/png", admin, "same-key");
    expect(replay).toEqual(first);
    expect((await settings()).logo.version).toBe(2);
  });

  it("refuses a key of another kind of write and a missing key, and stores nothing", async () => {
    const made = await app.request(`/v1/venues/${VENUE}/floor-items`, {
      method: "POST",
      headers: { ...(admin as Record<string, string>), "content-type": "application/json", "Idempotency-Key": "floor-key" },
      body: JSON.stringify({ type: "wall" }),
    });
    expect(made.status).toBe(201);
    expect(await put(png(64, 64), "image/png", admin, "floor-key")).toMatchObject({ status: 400, body: { code: "invalid_request" } });
    const none = await app.request(PATH, { method: "PUT", headers: { ...admin, "content-type": "image/png" }, body: png(64, 64) });
    expect(none.status).toBe(400);
    expect((await settings()).logo).toBeNull();
  });

  it("gives each of two concurrent uploads its own version, and the last one wins", async () => {
    const [a, b] = await Promise.all([put(png(64, 64, { seed: 4 })), put(png(64, 64, { seed: 5 }))]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.body.logo.version, b.body.logo.version].sort()).toEqual([1, 2]);
    const last = a.body.logo.version === 2 ? a : b;
    expect((await settings()).logo).toEqual(last.body.logo);
  });

  it("is ignored in the body of PUT /online-booking, and a theme save leaves it", async () => {
    const { logo } = (await put(png(64, 64))).body;
    const res = await app.request(`/v1/venues/${VENUE}/online-booking`, {
      method: "PUT",
      headers: { ...(admin as Record<string, string>), "content-type": "application/json" },
      body: JSON.stringify({ theme: { logoUrl: "https://example.com/l.png" }, logo: null, logoUpload: { uploadAvailable: false } }),
    });
    expect(res.status).toBe(200);
    const saved = (await res.json()) as any;
    expect(saved.logo).toEqual(logo);
    expect(saved.logoUpload.uploadAvailable).toBe(true);
    expect(saved.theme.logoUrl).toBe("https://example.com/l.png");
    expect((await settings()).logo).toEqual(logo);
  });
});

describe("C118 the engine reads the bytes and strips the metadata", () => {
  const refused = async (body: BodyInit, type: string | null, code: string, status: number) => {
    const res = await put(body, type);
    expect(res, String(type)).toMatchObject({ status, body: { code } });
    expect(await stored()).toBeNull();
  };

  it("refuses an empty body, other types and a header that does not agree with the bytes", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>alert(1)</script></svg>';
    const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.from([64, 0, 64, 0, 0, 0, 0]), Buffer.from(";")]);
    const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.from([30, 0, 0, 0]), Buffer.from("WEBPVP8 "), Buffer.alloc(22)]);
    for (const [body, type] of [
      [Buffer.alloc(0), "image/png"],
      [svg, "image/svg+xml"],
      [svg, "image/png"],
      [gif, "image/gif"],
      [gif, "image/png"],
      [webp, "image/webp"],
      [webp, "image/jpeg"],
      ["<html><script>alert(1)</script></html>", "image/jpeg"],
      [png(64, 64), "image/jpeg"],
      [png(64, 64), "image/jpg"],
      [png(64, 64), "application/octet-stream"],
      [JPEG, "image/png"],
      [png(64, 64), null],
    ] as const) {
      await refused(body, type, "logo_unsupported_type", 415);
    }
  });

  it("refuses a PNG that is cut off, damaged or has no image data", async () => {
    const whole = png(64, 64);
    const iend = pngChunk("IEND");
    for (const file of [
      PNG_SIGNATURE,
      whole.subarray(0, 40),
      whole.subarray(0, whole.length - 1),
      whole.subarray(0, whole.length - iend.length), // no IEND
      Buffer.concat([PNG_SIGNATURE, ihdr(64, 64), iend]), // no IDAT
      Buffer.concat([PNG_SIGNATURE, idat(64, 64), ihdr(64, 64), iend]), // IHDR not first
      Buffer.concat([PNG_SIGNATURE, ihdr(64, 64), ihdr(64, 64), idat(64, 64), iend]), // two IHDR
      Buffer.concat([PNG_SIGNATURE, ihdr(64, 64, 3), idat(64, 64), iend]), // palette type, no PLTE
      Buffer.concat([PNG_SIGNATURE, ihdr(64, 64, 2, 4), idat(64, 64), iend]), // depth the type does not allow
      png(64, 64, { extra: [pngChunk("ABCD", "x")] }), // unknown critical chunk
      flipped(whole, 20), // a byte of IHDR changed: its CRC fails
      Buffer.concat([whole.subarray(0, 33), Buffer.from([0xff, 0xff, 0xff, 0xff]), whole.subarray(37)]), // a length past the end
    ]) {
      await refused(file, "image/png", "logo_unsupported_type", 415);
    }
  });

  it("refuses a JPEG that is cut off or malformed", async () => {
    const sof = JPEG.indexOf(Buffer.from([0xff, 0xc0]));
    const sos = JPEG.indexOf(Buffer.from([0xff, 0xda]));
    for (const file of [
      JPEG.subarray(0, 3),
      JPEG.subarray(0, sos + 20), // in the scan, no EOI
      JPEG.subarray(0, JPEG.length - 2), // no EOI
      Buffer.concat([JPEG.subarray(0, sos), Buffer.from([0xff, 0xd9])]), // no scan
      Buffer.concat([JPEG.subarray(0, sof), JPEG.subarray(sos)]), // a scan with no frame
      jpegWith([JPEG.subarray(sof, sof + 2 + JPEG.readUInt16BE(sof + 2))]), // two frames
      jpegWith([Buffer.from([0xff, 0xf7, 0, 4, 0, 0])]), // an unknown marker
      jpegWith([Buffer.from([0xff, 0xe1, 0xff, 0xff, 0, 0])]), // a length past the end
    ]) {
      await refused(file, "image/jpeg", "logo_unsupported_type", 415);
    }
  });

  it("refuses a size under 64 or over 1024 on a side, and a header that claims a huge image", async () => {
    for (const [width, height] of [
      [63, 64],
      [64, 63],
      [1025, 64],
      [64, 1025],
      [0, 0],
    ]) {
      await refused(png(width!, height!), "image/png", "logo_bad_dimensions", 422);
    }
    // The header claims what a decoder would allocate. The engine reads only the header, so a tiny body is enough.
    const bomb = Buffer.concat([PNG_SIGNATURE, ihdr(100_000, 100_000), idat(64, 64), pngChunk("IEND")]);
    await refused(bomb, "image/png", "logo_bad_dimensions", 422);
    await refused(Buffer.concat([PNG_SIGNATURE, ihdr(0xffffffff, 64), idat(64, 64), pngChunk("IEND")]), "image/png", "logo_bad_dimensions", 422);
    await refused(jpegSized(65_535, 65_535), "image/jpeg", "logo_bad_dimensions", 422);
    await refused(jpegSized(96, 0), "image/jpeg", "logo_bad_dimensions", 422);
  });

  it("stores image data that would inflate far past its header as it is, without inflating it", async () => {
    // 20 MB of zeros deflate to about 20 KB. The engine never inflates IDAT, and a decoder stops at 64 by 64.
    const bomb = Buffer.concat([PNG_SIGNATURE, ihdr(64, 64), pngChunk("IDAT", deflateSync(Buffer.alloc(20 * 1024 * 1024))), pngChunk("IEND")]);
    expect(bomb.length).toBeLessThan(204_800);
    const res = await put(bomb);
    expect(res.body.logo).toMatchObject({ width: 64, height: 64, byteSize: bomb.length });
  });

  it("takes 64 and 1024 pixels on a side", async () => {
    expect((await put(png(64, 1024))).body.logo).toMatchObject({ width: 64, height: 1024 });
    expect((await put(png(1024, 64))).body.logo).toMatchObject({ width: 1024, height: 64 });
  });

  it("takes a body of 204,800 bytes and refuses one more byte with logo_too_large, even over the general limit", async () => {
    const base = png(64, 64);
    const pad = (total: number) => png(64, 64, { extra: [pngChunk("tEXt", Buffer.alloc(total - base.length - 12, 0x41))] });
    const fits = await put(pad(204_800));
    expect(fits.status).toBe(200);
    expect(fits.body.logo.byteSize).toBe(base.length);
    for (const size of [204_801, 300 * 1024, 2 * 1024 * 1024]) {
      const res = await put(pad(size));
      expect(res, String(size)).toMatchObject({ status: 413, body: { code: "logo_too_large", retryable: false } });
    }
    expect((await settings()).logo.version).toBe(1);
  });

  it("stops reading a body with no Content-Length once it passes 200 KB", async () => {
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (sent >= 5 * 1024 * 1024) return controller.close();
          sent += 1024;
          controller.enqueue(new Uint8Array(1024));
        },
      },
      { highWaterMark: 0 },
    );
    const res = await put(stream);
    expect(res).toMatchObject({ status: 413, body: { code: "logo_too_large" } });
    expect(sent).toBeLessThan(1024 * 1024);
  });

  it("drops every PNG chunk off the allow-list and the bytes after IEND, and keeps the image", async () => {
    const kept = [
      pngChunk("gAMA", Buffer.from([0, 0, 0xb1, 0x8f])),
      pngChunk("sRGB", Buffer.from([0])),
      pngChunk("cHRM", Buffer.alloc(32, 1)),
      pngChunk("sBIT", Buffer.from([8, 8, 8])),
    ];
    const dropped = [
      pngChunk("tEXt", "Author\0Jane Doe"),
      pngChunk("iTXt", "Comment\0\0\0\0\0<script>alert(1)</script>"),
      pngChunk("zTXt", "Title\0\0x"),
      pngChunk("eXIf", Buffer.from("MM\0*\0\0\0\x08GPSLatitude 40.4168 N")),
      pngChunk("iCCP", "icc\0\0profile"),
      pngChunk("tIME", Buffer.from([7, 234, 12, 7, 12, 0, 0])),
      pngChunk("acTL", Buffer.alloc(8)), // an animated PNG's control chunk
      pngChunk("prVt", "a private ancillary chunk"),
    ];
    const trailer = Buffer.from("<html><script>alert(document.cookie)</script></html>PK\x03\x04polyglot");
    const file = png(64, 64, { extra: [...kept, ...dropped], trailer });
    const res = await put(file);
    expect(res.status).toBe(200);
    const bytes = (await stored())!;
    expect(pngChunks(bytes)).toEqual(["IHDR", "gAMA", "sRGB", "cHRM", "sBIT", "IDAT", "IEND"]);
    expect(bytes).toEqual(png(64, 64, { extra: kept }));
    for (const text of ["Jane", "script", "GPS", "profile", "PK", "private"]) expect(bytes.includes(text), text).toBe(false);
    expect(decodedPixels(bytes)).toEqual({ width: 64, height: 64, rows: 64 });
    expect(res.body.logo).toMatchObject({ sha256: sha(bytes), byteSize: bytes.length, width: 64, height: 64 });
  });

  it("drops APP1 to APP13, APP15, COM and the bytes after EOI of a JPEG, and keeps APP0, APP14 and the image", async () => {
    const exif = jpegSegment(0xe1, Buffer.concat([Buffer.from("Exif\0\0MM\0*"), Buffer.from("GPSLatitude 40.4168 N, Make Phone, Artist Jane")]));
    const xmp = jpegSegment(0xe1, "http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>Jane</x:xmpmeta>");
    const icc = jpegSegment(0xe2, "ICC_PROFILE\0\x01\x01profile");
    const photoshop = jpegSegment(0xed, "Photoshop 3.0\0Jane");
    const app15 = jpegSegment(0xef, "private");
    const comment = jpegSegment(0xfe, "<script>alert(1)</script>");
    const adobe = jpegSegment(0xee, Buffer.from("Adobe\0\x64\0\0\0\0\x01"));
    const file = jpegWith([exif, xmp, icc, adobe, photoshop, app15, comment], Buffer.from("<html>PK\x03\x04trailer</html>"));
    const res = await put(file, "image/jpeg");
    expect(res.status).toBe(200);
    const bytes = (await stored())!;
    expect(bytes).toEqual(Buffer.concat([JPEG.subarray(0, 2), adobe, jpegStored().subarray(2)]));
    expect(jpegMarkers(jpegStored())).toEqual([0xe0, 0xdb, 0xc4, 0xc0, 0xda, 0xd9]);
    expect(jpegMarkers(bytes)).toEqual([0xee, 0xe0, 0xdb, 0xc4, 0xc0, 0xda, 0xd9]);
    for (const text of ["Exif", "GPS", "Jane", "ICC", "Photoshop", "private", "script", "Lavc", "PK", "html"]) {
      expect(bytes.includes(text), text).toBe(false);
    }
    expect(res.body.logo).toMatchObject({ width: 96, height: 80, sha256: sha(bytes), byteSize: bytes.length });
  });
});

describe("C119 only a staff session of a venue admin writes the logo", () => {
  it("refuses another role, any API key, another venue, no credentials and an untrusted origin, and stores nothing", async () => {
    await addKey(db, "logo-admin-key", "owner", [VENUE], "admin");
    await addKey(db, "logo-write-key", "writer", [VENUE], "write");
    const cases: [Who | Record<string, never>, number, string][] = [
      [await signUp("write"), 403, "forbidden"],
      [await signUp("read"), 403, "forbidden"],
      [{ apikey: "logo-admin-key" }, 403, "forbidden"],
      [{ apikey: "logo-write-key" }, 403, "forbidden"],
      [await signUp("admin", OTHER), 404, "venue_not_found"],
      [{}, 401, "unauthorized"],
    ];
    for (const [who, status, code] of cases) {
      expect(await put(png(64, 64), "image/png", who as Who), JSON.stringify(who)).toMatchObject({ status, body: { code } });
      expect(await remove(who as Who)).toMatchObject({ status, body: { code } });
    }
    const evil = await put(png(64, 64), "image/png", admin, "evil", { origin: "https://evil.example" });
    expect(evil).toMatchObject({ status: 403, body: { code: "forbidden" } });
    // A body a page could send cross-site without a preflight is refused before the route reads it.
    expect(await put(png(64, 64), "text/plain")).toMatchObject({ status: 400, body: { code: "invalid_request" } });
    expect(await stored()).toBeNull();
    expect((await db.execute(sql`select count(*)::int as n from venue_logos`)).rows[0]).toEqual({ n: 0 });
  });

  it("lets an admin key read logoUpload, which it cannot use", async () => {
    await addKey(db, "logo-admin-key", "owner", [VENUE], "admin");
    const res = await app.request(`/v1/venues/${VENUE}/online-booking`, { headers: { apikey: "logo-admin-key" } });
    expect(((await res.json()) as any).logoUpload.uploadAvailable).toBe(true);
  });
});

describe("C121 the removal", () => {
  it("empties the logo, raises the version, and a later upload continues from it", async () => {
    const first = await put(png(64, 64));
    const res = await remove(admin, "remove-key");
    expect(res).toEqual({ status: 200, body: { logo: null, version: 2 } });
    expect((await settings()).logo).toBeNull();
    expect(await stored()).toBeNull();
    expect(await remove(admin, "remove-key")).toEqual(res);
    expect(await remove()).toEqual({ status: 200, body: { logo: null, version: 2 } });
    const back = await put(png(64, 64));
    expect(back.body.logo).toMatchObject({ version: 3, sha256: first.body.logo.sha256 });
    expect(back.body.logo.url).toBe(first.body.logo.url);
  });

  it("answers version 0 for a venue that never had a logo, and refuses an upload's key", async () => {
    expect(await remove()).toEqual({ status: 200, body: { logo: null, version: 0 } });
    await put(png(64, 64), "image/png", admin, "upload-key");
    expect(await remove(admin, "upload-key")).toMatchObject({ status: 400, body: { code: "invalid_request" } });
    expect((await settings()).logo.version).toBe(1);
  });

  it("goes with the venue, and a guest erasure leaves it", async () => {
    await put(png(64, 64));
    await addKey(db, "logo-admin-key", "owner", [VENUE], "admin");
    const erased = await app.request(`/v1/venues/${VENUE}/erasure`, {
      method: "POST",
      headers: { apikey: "logo-admin-key", "content-type": "application/json" },
      body: JSON.stringify({ principal: "guest@example.com" }),
    });
    expect(erased.status).toBe(200);
    expect((await settings()).logo.version).toBe(1);
    // The venue's other rows do not cascade (demo/purge.ts deletes them first). The logo does.
    for (const table of ["tables", "services", "floor_items", "tombstones", "events"]) {
      await db.execute(sql`delete from ${sql.identifier(table)} where venue_id = ${VENUE}`);
    }
    await db.execute(sql`delete from grants where venue_id = ${VENUE}`);
    await db.execute(sql`delete from venues where id = ${VENUE}`);
    expect((await db.execute(sql`select count(*)::int as n from venue_logos`)).rows[0]).toEqual({ n: 0 });
  });
});
