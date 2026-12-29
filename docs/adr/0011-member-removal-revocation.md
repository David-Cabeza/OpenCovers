# ADR-0011: Member removal revokes what the person left behind

- Status: Accepted
- Date: 2026-11-16
- Deciders: David Cabeza

## Context

[ADR-0009](0009-venue-members.md) lets an admin remove a member. It stated three limits on purpose: removal does not revoke sessions, does not touch API keys or webhook endpoints the person made, and (until [ADR-0010](0010-membership-audit.md)) left no record. ADR-0010 added the append-only `membership_audit` log, including `member_removed`. This ADR does not redefine that log. It closes the other limits.

Those limits fail silent. A person who leaves keeps a working API key and a webhook that still receives guest events. A restaurant has staff turnover, so this is the normal case.

What the code shows:

- **Sessions.** Better Auth owns the `session` table. A row has a `user_id` and nothing about a venue. A session is global to the account, so revoking only one venue's sessions is impossible.
- **Keys.** `api_keys` has no link to a user. Venue key revocation deletes the grant for that venue, and deletes the key row when no grant remains.
- **Webhooks.** `webhook_endpoints` has no creator column.
- **Audit.** ADR-0010 records `member_removed` with ids and a role, and has no read route.

## Decision drivers

- **Fail visible and recoverable, not silent.** A removal must not leave working credentials behind unnoticed, and must not destroy what an admin cannot get back.
- **No lock-out of other venues.** One account may serve several venues.
- **One transaction.** A half-done removal is worse than none.
- **Honest scope.** State what stays unknown for rows that predate the change.

## Decision

### Removal does three more things in the same transaction

`removeMember` keeps the last-admin lock from ADR-0009 and the `member_removed` audit row from ADR-0010 unchanged. After it deletes the membership, in the same transaction, it also:

1. **Revokes the API keys the person made in this venue.** It removes this venue's grant from each key whose `created_by` is the person, and deletes the key row when no grant remains. This is what an admin revoking the key does. A key that also holds another venue keeps the other grant.
2. **Revokes the person's sessions, only when the removal was their last membership.** See below.
3. **Flags the webhook endpoints the person made in this venue** by setting `creator_departed_at`. It does not delete, disable or pause them.

If any step fails, the whole removal rolls back: the membership stays, nothing is revoked, and no audit row exists. The `last_admin` and `member_not_found` refusals return before any of it runs, so nothing is revoked then either.

The response of `DELETE /v1/venues/{venueId}/members/{userId}` gains `revoked` with the counts `keys`, `sessions` and `webhooksFlagged`. The counts are not stored in `membership_audit`, whose rows hold ids and a role only (ADR-0010). The row says who removed whom, and the response says what was revoked.

### Sessions

The per-request membership check already ends the person's access to this venue on their next request, so a session grants nothing in a venue they left. Revoking it matters when the session would otherwise serve no venue, or could be used for something that needs no membership, such as creating a venue under `SIGNUP=open`.

- **No membership left.** Delete every session row of the account. The person is signed out everywhere. The account stays and can sign in again and be invited again.
- **Another membership remains.** Keep the sessions and report `0`. Revoking would sign the person out of venues where they are still staff.

Consequence for ADR-0009: after a removal that was the last membership, the person's next request fails with `unauthorized` (401), not `venue_not_found`, and they sign in again before redeeming a new invitation. When they keep another venue it is still `venue_not_found`.

### Keys

`api_keys` gains a nullable `created_by` (a user id, `on delete set null`), set going forward when a staff session mints a venue key. Existing rows, keys made with an `admin` key, and keys from `POST /v1/auth/keys` stay null. Their creator is unknown and removal does not touch them. After a leaver who handled such keys, an admin should still review `GET /v1/venues/{venueId}/keys`. Revoked keys are deleted, as key revocation already does.

### Webhooks

`webhook_endpoints` gains a nullable `created_by` (same rules) and a nullable `creator_departed_at`. A webhook made by a staff session records its creator. One made with a key, and every existing row, has none. On removal the person's endpoints in this venue get `creator_departed_at` and keep delivering. `GET /v1/venues/{venueId}/webhooks` returns `creatorDepartedAt` so an admin can review and delete what they do not trust. The creator's id is not exposed. The flag is not cleared if the person is invited again.

Deleting would silently break an integration whose secret cannot be restored. Disabling would do the same without a record. A flag fails visible: delivery continues, and a person can see it and decide.

### Reading the audit log

ADR-0010 left the log without a read route. `GET /v1/venues/{venueId}/audit` reads `membership_audit`, behind `adminOnly`. A `read` or `write` session or key fails with `forbidden`. An `admin` key may read it. This differs from members and invitations, which refuse every key, because those show names and emails. The log shows opaque ids and a role only. A caller outside the venue gets `venue_not_found`.

It returns `{ entries, nextCursor }`, newest first, each entry with `id`, `action`, `actorUserId`, `targetUserId`, `invitationId`, `role` and `occurredAt`. `limit` is 1 to 200, default 50. `cursor` is the previous `nextCursor` and is bound to the venue. A cursor from another venue, a malformed one, and a bad limit fail with `invalid_request`. It is not exposed through MCP. Retention (ADR-0010) still prunes old rows.

### Errors

No new error code.

## Consequences

**Easier.** Removing a leaver ends their keys and, with no other venue, their sessions, in one step with no SQL. Webhooks they made stay running and are marked for review. An admin reads who invited, joined and removed whom.

**Harder.** Removal writes more rows inside the ADR-0009 lock, so concurrent removals in one venue stay serialized. Removing someone whose key an integration depends on breaks it at once, and the admin mints a new key.

**Accepted.**

- Keys and webhooks made before this change, and any made with a key, have no known creator. Removal does not reach them.
- Sessions are kept when the person has another venue. Their account stays usable there.
- The audit counts of what was revoked are in the response only, not stored.
- A person removed under `SIGNUP=open` can still sign in again and create a venue of their own. Removal ends access, not the account.

## Alternatives considered

- **Revoke sessions on every removal.** Rejected. Sessions are global, so it signs the person out of other venues where they are still staff.
- **Never revoke sessions.** Rejected. A person with no venue left keeps a live login.
- **Revoke only this venue's sessions.** Not possible. `session` has no venue.
- **Delete or disable the removed person's webhooks.** Rejected. Silent breakage of an integration, with no way to restore the secret.
- **Leave keys and webhooks to manual review.** Rejected. That is the silent failure this ADR ends.
- **Revoke every key in the venue.** Rejected. Without a creator link it would revoke other people's keys.
- **Backfill `created_by` on old rows.** Rejected. The creator is unknown, and a guess would revoke the wrong key.
- **Add a details column to `membership_audit` for the counts.** Rejected for now. ADR-0010 chose id-only rows, and the response already carries the counts.
- **A second audit table.** Rejected. It would duplicate ADR-0010.
- **Restrict the audit read to sessions.** Rejected. It holds no emails or names, and `adminOnly` is the convention.

## Amendment 2026-12-07: invitations the person issued

An admin can create an invitation, of any role, and keep its token. Before this amendment a removal did not touch the `invitations` table, so a pending invitation the removed person issued stayed redeemable until it expired (at most 336 hours), and redeeming it gave them a membership in the venue again. That is a working credential left behind, which the first decision driver rules out.

`removeMember` now does a fourth thing in the same transaction: it sets `revoked_at` on every invitation of the venue whose `invited_by` is the removed person and that is not redeemed, not revoked and not expired. This is what an admin revoking the invitation does, and each one writes the same `invite_revoked` row to `membership_audit`, with the remover as actor. A redemption of one of them then fails with `invalid_invitation`. The response's `revoked` gains the count `invitations`. Invitations issued by others, redeemed ones, and ones the person issued in another venue are untouched. If any step fails, the removal rolls back as before. [ADR-0016](0016-member-roles-and-creator-transfer.md) applies the same rule to a role change that takes `admin` away.

Revoking was chosen over a check at redemption that the inviter is still an admin. A check would leave the invitation listed as pending while it no longer works and would write nothing to the audit log. Revoked invitations show as `revoked` in the list, where an admin can see them and issue new ones.

**Accepted.** `invitations.invited_by` is `on delete set null`. An invitation whose inviter account was deleted, which nothing in the product does, has no inviter, and no removal reaches it. An admin revokes it by hand. Removals made before this amendment are not replayed: a pending invitation they left expires within 336 hours of its creation, or an admin revokes it.

## Amendment 2026-12-08: key grants the person gave

A key is registered once, and `created_by` records only who registered it first. A repeat with the same principal and role adds a grant (C81) and records nothing. So a person with a second account could register a key from it in another venue, then add the same key to this venue; removing them reached no key, since none had them as creator, and the key kept its grant here with no expiry. A security review confirmed it with a test.

`grants` gains a nullable `granted_by` (a user id, `on delete set null`), set when a staff session gives a venue grant. A repeat that finds the grant already there keeps the one who gave it first. Removal now revokes this venue's grant of each key whose grant here the person gave, as well as of each key they made, as before. A key left with no grant is deleted. `revoked.keys` counts the keys that lost this venue's grant, and the response shape does not change.

The migration credits each existing venue grant to the key's creator, the only record there is. That reaches nothing removal did not already reach; it adds the same reach to a demotion ([ADR-0016](0016-member-roles-and-creator-transfer.md), amendment of the same date). The all-venues grant `*` is given only through the instance key route, which records no one, and stays null.

**Accepted.** A grant given with a key, or through `POST /v1/auth/keys`, has no giver, and no removal reaches it. A grant given before this amendment by someone other than the key's creator is credited to the creator; the removal of the person who gave it does not reach it. An admin still reviews `GET /v1/venues/{venueId}/keys` after a leaver.

## Amendment 2026-12-09: a credential written after the revocation

Removal and demotion revoke the invitations and key grants they see. The admin check for `POST /v1/venues/{venueId}/invitations` and `.../keys` ran when the request headers arrived, and the body was read later, so a client that sent the headers and held the body until the removal committed wrote a credential the revocation had not seen. A security audit raised it and a test with a held body confirmed it (an invitation, a key grant, and after a demotion).

`createInvitation` and `addVenueKey` now read the actor's membership with `FOR SHARE` as the first statement of their transaction. Removal and demotion lock the venue's admin rows `FOR UPDATE` first, so the write either commits before the revocation, which then revokes it, or waits and finds the actor removed (`venue_not_found`) or no longer admin (`forbidden`). No new lock order: the share lock is taken before any other lock in those transactions, and the audit entry still goes last. A key grant from a session that ended while the body was in flight is refused as `unauthorized`.

**Accepted.** A request made with an `admin` API key has no member to check, as before; it is revoked by revoking the key.

## Amendment 2026-12-14: any write, not only the credential ones

The 2026-12-09 amendment closed the held-body window for invitations and key grants only. The venue middleware still checked the membership when the headers arrived and left the body to the handler, so an admin who sent `POST .../erasure` or `PUT .../config` with its headers, held the body, and was removed meanwhile still had the write commit afterwards (audit finding H4, shown with a test). That is the same silent failure for the actions that are destructive or change configuration: erasure, deleting a table, a service or a floor item, a configuration change, a webhook and the venue export.

The venue middleware now reads the whole body of every `POST`, `PUT`, `PATCH` and `DELETE` before it reads the membership, the role or the key. Hono caches that read, so the handler's own `req.json()` costs nothing and parses the same bytes. The body is already limited to 256 KB. The authorisation then runs after the last wait the client controls, so it is the check at the moment of the write. A request whose sender was removed meanwhile fails as a new one from them would: `venue_not_found`, or `unauthorized` when the removal ended their last membership and their sessions.

Chosen over re-reading the role under `lockMemberRole` in each destructive transaction: one change covers every route and any later one, where the lock needs a call in each transaction and a test to keep it there. The lock stays for invitations and key grants, where the check and the write must be one atomic step; here a window of a few milliseconds between the check and the handler remains, as it does for any request.

**Accepted.** The body of an unauthenticated write to a venue path is now read, up to 256 KB, before the refusal. The logo upload (`PUT .../online-booking/logo`) is not covered: it has its own, larger limit, and a reversible image is low impact. A request made with an `admin` API key has no member to check, as before.

## Amendment 2026-12-26: a stranger's body is not read

The amendment of 2026-12-14 moved the whole authorisation of a venue write after its body, and accepted that the body of an unauthenticated write is read, up to 256 KB, before the refusal. One check was doing two jobs. Only one of them, whether the caller may still write, has to wait for the body. Whether anyone is calling at all does not.

A write that needs credentials now goes through these steps, in this order. They are the writes under `/v1/venues/{venueId}`, `POST /v1/venues`, `POST` and `DELETE /v1/auth/keys`, `POST /v1/account/transfer-creator` and `POST /v1/invitations/redeem`:

1. A declared size over 256 KB fails with `invalid_request`, unread.
2. The origin of a cookie write (C22) and the query (C155) are checked.
3. A caller without a registered key or a live session, whichever the route takes, gets the refusal of the route, unread.
4. The body is read, and counted up to 256 KB when it declares no size.
5. The authorisation of 2026-12-14 runs whole: key or session, membership, role.

Step 3 decides nothing else. A key of another venue, a `read` role and a member removed while the body is in flight are all answered by step 5, as before, so the guarantee of 2026-12-14 stands: the check that lets a write through runs after the last wait the client controls. That the API waits for the body of a registered key and not for that of an invented one tells a stranger nothing new: a whole request already gets 404 with a key of another venue and 401 with an invented one.

The rest reads as little as it can of a stranger's body:

- A path or a method with no route, under `/api/auth` too, and the public cancel and leave, which take no body, read none.
- `/api/auth/*` has to read one from people who are not signed in yet, and Better Auth reads it before it looks at the session. It reads 4 KB. The longest legitimate body, a sign-up with an address of 254 characters, a password of 128 and a name of 100, the last two in letters of 3 bytes, is about 1.1 KB. Someone signed in keeps 256 KB, because an OAuth consent carries a text the client chooses. Better Auth is called once the body has arrived. With `MCP_REMOTE=experimental`, the OAuth routes that take a form read one of up to 8 KB from anyone (C156).
- `POST /v1/invitations/check` reads 1 KB. A token makes a body of 92 bytes.
- The four public routes that take a guest's body keep 16 KB (C52). The three with a booking key read it once the key names a venue.
- `POST /api/demo/reset` reads none from anyone who is not signed in, on an instance with the demo on.
- The middleware that asks who is calling then reads the body, up to the limit of the route, for the readers after it.
- A route that is added and not listed in `BODY_RULES` reads 4 KB, and `apps/api/test/unknown-caller-body.test.ts` asks every route of the program how much it reads.

Rejected: a limit per client address on refused writes. The tablets of a restaurant and the phones of its guests often share one address, so a guest could stop the staff from booking or seating. A limit only for requests with no key does not help either, because a key can be invented.

**Accepted.** A write by a known caller costs one more read of the key or the session. A route that takes a body from anyone still waits for it, up to its limit. A known caller's body is still read, up to 256 KB, before the venue refuses them. This replaces the first sentence of the "Accepted" of 2026-12-14. The logo upload is not affected: it is authorised first and reads its body after.
