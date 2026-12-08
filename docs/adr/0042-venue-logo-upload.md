# ADR-0042: A venue uploads its own logo

- Status: Proposed
- Date: 2026-12-06
- Deciders: David Cabeza (owner)

The owner approved the six choices below on 2026-12-06. Steps 2 to 4 of the Rollout are built, with contract version 0.9.0: C117 to C122 pass in [conformance-status.md](../contract/conformance-status.md). Step 3 set the `logo_read` limit at 3000 reads in 15 minutes per address. Step 5, the Settings card, is left. When more than one reason refuses an upload, `logoUpload.unavailableReason` names the first of `demo`, `no_widget_host` and `no_report_contact`: the demo refuses whatever else is set, and an instance with no address to serve a logo at is refused before one with no contact for notices about it.

## Context

Today a venue's logo is `theme.logoUrl`, an `https` address the venue hosts itself (`apps/api/src/lib/online-booking.ts`). The widget reads it (`apps/widget/src/theme.ts`) and the guest emails read it (`email-venue.ts`, `email-layout.ts`). A venue with no web space has no logo.

The engine stores no files. There is no volume for uploads in `compose.prod.yaml` or `compose.demo.yaml`, and `pnpm-lock.yaml` holds no image library.

Hosting an image chosen by a stranger under our domain has a real risk: illegal content, or a phishing image, at a stable address with a long cache. Sign-in with a verified address, one logo per venue, a small size and `noindex` limit it and do not prevent it. For a hosting service the DSA (art. 16) asks for a way to notify and act, and the LSSI (art. 16) exempts only a provider that removes content promptly once it knows of it. That is an inference from public text, not legal advice.

The contract rules of CLAUDE.md apply: every write carries an idempotency key and produces a monotonic version. `PUT /online-booking` does neither in the code today, although `openapi.yaml` lists the header there. The logo does not copy that gap.

## Decision

The six choices the owner approved on 2026-12-06:

1. **No upload in the public hosted demo.** A demo sandbox shows only the logo of its template. The API refuses the upload in demo mode and says so, with `logoUpload.uploadAvailable` false and `logo_upload_unavailable`. Uploads work on an instance of your own.
2. **Only a staff session of a venue admin.** No API key of any role, and no MCP tool. This is the guard of the invitations routes (`adminOnly` and `staffSessionOnly` in `apps/api/src/app.ts`).
3. **Read the bytes and strip the metadata, with no new library.** No `sharp`, no native binary.
4. **After a replacement, an old email's address redirects (`302`) to the current logo. After a removal it answers `404`.**
5. **The address for content notices is an environment variable, `LOGO_TAKEDOWN_CONTACT`, never a value in the repository.** An operator removes a logo by its `publicId` with a command.
6. **200 KB, and 64 to 1024 pixels on each side, PNG and JPEG only.**

### Storage

One new table, `venue_logos`, one row per venue: `venue_id` (primary key, foreign key to `venues` with `ON DELETE CASCADE`), `public_id` (random, stable), `bytes` (`bytea`, null after a removal), `content_type`, `sha256`, `width`, `height`, `byte_size`, `version` and `updated_at`, with a `CHECK` on `byte_size`. The bytes go in the same `pg_dump` as everything else, and deleting a venue deletes its logo. A disk volume or an object store would add a copy, a cleanup outside the transaction, or a service with credentials, for a file of 200 KB per venue. The row is never deleted on a removal, only emptied, so `version` cannot go back to 1.

### The image

PNG and JPEG only. SVG can carry script and mail clients do not draw it. WebP is not drawn by desktop Outlook. The body is the raw image with `Content-Type` `image/png` or `image/jpeg`, no JSON and no base64. 200 KB fits under the 256 KB body limit of `apps/api/src/app.ts`, which says `invalid_request` for a larger body. The route answers `logo_too_large` for any body over 200 KB, so the build gives the route its own limit.

The type is decided by the bytes and the header must agree. The engine reads the width and height from the `IHDR` chunk of a PNG and the start-of-frame marker of a JPEG, in about 60 lines of its own. It then rebuilds the file from an allow-list, which is stronger than the deny-list of the first design: a PNG keeps `IHDR`, `PLTE`, `tRNS`, `IDAT`, `IEND`, `gAMA`, `cHRM`, `sRGB` and `sBIT`, and a JPEG keeps its image segments plus `APP0` and `APP14`. Everything else is dropped, so the GPS position and the author of a phone photo go. A JPEG keeps `APP14` because without its colour transform some files change colour. Bytes after `IEND` or `EOI` are dropped. The engine does not decode or re-encode the pixels. A hand-made file that is valid and strange passes as it is, with `nosniff`, a fixed type and a `sandbox` policy on the route as the containment. Re-encoding with `sharp` stays an option if abuse appears.

### The public address

`GET /w/logo/{publicId}/{sha256}.{png|jpg}` on the widget host (`WIDGET_ADDRESS`), the origin without cookies. It has two segments after `/w/`, so it does not meet `/w/{bookingKey}`, and Caddy already forwards `/w/*` of that host. The headers are fixed (C120): the stored `Content-Type`, `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: cross-origin`, `Referrer-Policy: no-referrer`, a one-year `immutable` cache because the hash is in the address, and no cookie.

An old hash for a venue that still has a logo gets `302` to the current address with a short cache, so an old email shows the new logo. The cost is that an old email can show an image the venue chose after that email was sent. A removed logo, an unknown `publicId` and an extension that does not match all give the same `404`.

The route has its own `logo_read` limit and does not use `public_read`. The first design put it there, and mail image proxies fetch from shared addresses, so a per-address limit of 300 in 15 minutes could break logos for many recipients. The number is set by the step that builds the route.

### The API

- `PUT /v1/venues/{venueId}/online-booking/logo`, body the image, and `DELETE` on the same path. `GET /online-booking` gains `logo` and `logoUpload`.
- `Idempotency-Key` is required on both, scoped to the venue and stored with the other keys. The same stored bytes hash to the same `sha256` and create no version. Any other image raises `logo.version` by one. There is no `If-Match`: the last accepted write wins and each is a version.
- Isolation is the usual one: another venue's id is `venue_not_found`. The public route knows only `publicId`, which does not reveal the venue id.
- A venue is limited to 20 writes of the logo an hour, in a bucket of its own.
- Four new error codes, described in `errors.md` and added to the registry when built: `logo_too_large` (`413`), `logo_unsupported_type` (`415`), `logo_bad_dimensions` (`422`) and `logo_upload_unavailable` (`409`).
- `logoUpload` carries `uploadAvailable`, `unavailableReason` (`demo`, `no_widget_host`, `no_report_contact`), the limits and `reportContact`, so the staff app checks a file before it sends it and hides the upload where it is refused. `DELETE` works even when uploads are unavailable.

### `theme.logoUrl` and the effective logo

Both stay. The uploaded logo wins. One function, `effectiveLogoUrl(theme, logo)`, is used by the guest emails and by the public config, which fills `theme.logoUrl` with the effective address, so the widget does not change. `GET /online-booking` keeps reading `theme.logoUrl` as the venue stored it. Writing our address into `theme.logoUrl` was rejected: a later save of the theme would overwrite it, and it would pin the address to the host of that moment. An email holds the address that was current when it was built.

### Notices and takedown

The operator sets `LOGO_TAKEDOWN_CONTACT`. An instance without it takes no upload (`no_report_contact`), because hosting without a way to report is the gap the DSA names. That is a choice of this record, easy to relax. `pnpm --filter @opencovers/api logo:remove -- PUBLIC_ID` empties the row with that `publicId`, raises its version and makes the address answer `404`. It needs database access, prints no venue name or contact, and does not block the venue from uploading again. [deploy.md](../deploy.md) says how to run it.

### The demo

`DEMO_MODE=1` refuses the upload, so the demo needs no daily upload cap and no purge work: the table has a cascade, and the demo tests already skip cascaded tables. A sandbox shows the logo of its template, which a later step adds to `apps/api/src/demo/template.ts` (ADR-0022). Reset and expiry delete the venue, so a template address that is gone answers `404`.

### Privacy

The logo is data of the venue, not of a guest. The erasure of a guest does not touch it, and the retention of [ADR-0037](0037-a-venue-sets-how-long-it-keeps-guest-data.md) does not apply to it. If a logo shows a face or a sole trader's name, it is still the venue's data, and `DELETE` removes it at once. Backups keep the bytes until they rotate.

## Rollout

Each step is one pull request on `main`:

1. This record, the contract and the docs. No code, no migration.
2. The table and the migration, `PUT` and `DELETE`, the byte reader and stripper, the idempotency key, the version, the limit, the error codes and the tests (C117, C118, C119, C121).
3. The public route with its headers, `effectiveLogoUrl` in the emails and the public config, the `302` and the `404` (C120, C121).
4. The demo refusal, the template logo, `LOGO_TAKEDOWN_CONTACT` and `logo:remove` (C119, C122).
5. The Settings card in the staff app.

`info.version` of `openapi.yaml` stays `0.6.0` until the engine builds the routes. The contract-route test does not list these routes as served, so it passes while they are documented and not built.

## Consequences

Easier: a venue with no web space has a logo in its emails and widget, and the existing backup covers the bytes.

Harder: the engine now stores and serves content chosen by outsiders, so someone must read the notice address and run the command. A file that is valid and odd is not re-encoded. Old emails can show a later logo. A removed logo breaks the image in old emails, and the venue's name next to it still reads.

We accept the open question of re-upload after a takedown: the command removes the content and not the venue's right to upload.

## Alternatives considered

- **Re-encode with `sharp`.** Neutralises odd files, adds a native library to the Docker image. Kept as an option if abuse appears.
- **A disk volume or an object store.** A new copy and a cleanup outside the transaction, or a service and credentials. Not worth it for one file per venue.
- **Upload in the public demo.** Anyone with a magic link could host an image under our domain. Refused by the owner.
- **API keys and MCP may upload.** A stolen key would upload with no browser. Refused by the owner.
- **A 404 for an old hash after a replacement.** Safer for the venue, but every old email loses its logo. The owner chose the redirect.
