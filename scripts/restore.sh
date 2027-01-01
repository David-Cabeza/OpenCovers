#!/usr/bin/env bash
# Restores an encrypted dump made by scripts/backup.sh (docs/hardening.md#restore).
#
#   scripts/restore.sh -f compose.prod.yaml -e .env.prod -k /path/to/dump-private.key -i opencovers-2026-12-09T0300.dump.age
#
# -k FILE  The age private key (the DUMP key, not the BLOCKING key). `-k -` reads it from standard input. It is never
#          copied or stored; keep it off the production server and run this on a spare machine.
# -n NAME  Name of the new database. Default `opencovers_restore`. It is created here and must not exist.
# -L       Put the copy in the place of the live database named by DB_NAME (default `opencovers`). Without -L the script
#          refuses that name. The API must be stopped (`oc stop api web`).
# -C       Restore nothing: close the access of the live database, for one that came from a copy some other way (by hand, or
#          with a snapshot of the whole server). Takes -f and -e only. The API must be stopped.
#
# A copy also brings back whatever gave access the day it was made: people removed since, old passwords, revoked keys. So
# -L closes all of it in the copy before it takes the place of the live database, and -C does the same to one already in
# place. They say so only after they have counted that nothing is left. Each venue gets one new link for its owner,
# printed at the end (docs/hardening.md#access-after-a-restore).
#
# With -L the copy is restored into `DB_NAME_restoring` and checked there. Only then do the two databases change names,
# in one transaction. The one from before is `DB_NAME_replaced_`, the time and the copy's number, until it is deleted,
# once the server confirms the change. A run that does not reach its end says NOT CHANGED, CHANGED or NOT KNOWN, and
# where the database from before is. It needs disk for both, and says so before it starts.
#
# Neither can make safe a copy of a database that somebody else has written in: use one from before (docs/hardening.md).
#
# The dump is decrypted into a pipe, so no plaintext copy is written to disk.
set -euo pipefail

usage() {
  echo "usage: restore.sh -f COMPOSE_FILE -e ENV_FILE -k KEY_FILE|- -i DUMP.age [-n NEW_DB_NAME] [-L]" >&2
  echo "       restore.sh -f COMPOSE_FILE -e ENV_FILE -C" >&2
  exit 2
}
log() { printf '%s restore: %s\n' "$(date -u +%FT%TZ)" "$*"; }
fail() { printf '%s restore: ERROR: %s\n' "$(date -u +%FT%TZ)" "$*" >&2; exit 1; }

compose="" envfile="" keyfile="" dump="" newdb="opencovers_restore" live=0 close_only=0
while getopts "f:e:k:i:n:LC" opt; do
  case "$opt" in
    f) compose=$OPTARG ;;
    e) envfile=$OPTARG ;;
    k) keyfile=$OPTARG ;;
    i) dump=$OPTARG ;;
    n) newdb=$OPTARG ;;
    L) live=1 ;;
    C) close_only=1 ;;
    *) usage ;;
  esac
done
[ -n "$compose" ] && [ -n "$envfile" ] || usage
if [ "$close_only" = 1 ]; then
  [ -z "$keyfile$dump" ] && [ "$live" = 0 ] && [ "$newdb" = opencovers_restore ] || usage
else
  [ -n "$keyfile" ] && [ -n "$dump" ] || usage
fi

docker_bin=${OC_DOCKER:-docker}
db_user=${DB_USER:-opencovers}
live_db=${DB_NAME:-opencovers}

[ -f "$compose" ] || fail "compose file not found: $compose"
[ -f "$envfile" ] || fail "env file not found: $envfile"

oc() { "$docker_bin" compose -f "$compose" --env-file "$envfile" "$@"; }
psql_in() { oc exec -T db psql -U "$db_user" -d "$1" -v ON_ERROR_STOP=1 -qAt "${@:2}"; }
psql_admin() { psql_in postgres "$@" < /dev/null; }
# An empty answer is no answer: the client in the container can be cut off, or the server gone, with nothing said.
drop() {
  local name sql=(-c "SET client_min_messages = warning")
  for name in "$@"; do sql+=(-c "DROP DATABASE IF EXISTS \"$name\" WITH (FORCE)"); done
  [ "$(psql_admin "${sql[@]}" -c "SELECT 'done'")" = done ]
}
# The number of a database, which it keeps when it is renamed, or `none`.
oid_of() {
  local oid
  oid=$(psql_admin -c "SELECT coalesce((SELECT oid::text FROM pg_database WHERE datname = '$1'), 'none')") && [ -n "$oid" ] && printf '%s' "$oid"
}
replaced_names() {
  local names
  names=$(psql_admin -c "SELECT coalesce(string_agg(datname, ' ' ORDER BY datname), 'none') FROM pg_database WHERE starts_with(datname, '${live_db}_replaced')") \
    && [ -n "$names" ] && printf '%s' "$names"
}
drop_replaced() {
  local names
  names=$(replaced_names) || return 1
  # shellcheck disable=SC2086
  [ "$names" = none ] || drop $names
}
# Whether the change was made. One whose client was cut off can still be running in the server: without the copy it can
# only fail, so the copy goes first, if it still has its own name, and the answer that follows is final.
settle() { drop "$target" && now=$(oid_of "$live_db"); }
insist() {
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    if "$@"; then return 0; fi
    sleep 1
  done
  return 1
}

# Compose lets the environment win over the file, and so does this.
public_url=${PUBLIC_URL:-$(sed -n 's/^[[:space:]]*PUBLIC_URL=//p' "$envfile" | tail -n 1 | sed -e 's/[[:space:]]#.*$//' -e 's/[[:space:]]*$//' -e "s/^[\"']//" -e "s/[\"']\$//")}
public_url=${public_url:-http://localhost}

# Closes whatever gives access in the database $1, in one transaction, and leaves in $access what the owner needs to open
# it again. It answers yes only after it has counted what is left and found nothing, before the commit and after it.
# scripts/restore-access.test.mjs fails when a table is added that is neither closed here nor said to be harmless.
# The accounts stay, with no way in: the logs point at them, and while there is one nobody can claim the instance as its
# first account. Their emails are set aside, so the same person can sign up again with theirs, as a new account.
access=""
close_access() {
  access=$(psql_in "$1" -v site="${public_url%/}" <<'SQL'
SET client_min_messages = warning;
-- Where a connection of the API looks for its tables, before this one changes it.
CREATE TEMP TABLE looked AS SELECT pg_catalog.current_schemas(true) AS path;
-- The copy is not to be trusted: with only the catalog in the path, no function or table of it can pass for another.
SET search_path = pg_catalog, pg_temp;
SET row_security = off;
BEGIN;
SET LOCAL oc.site = :'site';
CREATE TEMP TABLE emptied (name text);
INSERT INTO emptied VALUES ('oauth_access_token'), ('oauth_refresh_token'), ('oauth_consent'), ('verification'), ('session'),
  ('account'), ('venue_memberships'), ('grants'), ('api_keys');
CREATE TEMP TABLE opened (id text, venue_id text, token_hash text);
CREATE TEMP TABLE said (n bigserial, line text);
CREATE TEMP TABLE noted (n bigserial, action text, target text, invitation text, role text);
-- Names and addresses come from the copy, and a line break or a terminal code in one would forge a line of the report.
-- So would enough spaces to fill the width of the screen.
CREATE FUNCTION pg_temp.plain(value text) RETURNS text LANGUAGE sql AS
  $$ SELECT left(regexp_replace(regexp_replace(value, '[\u0001-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2066-\u2069]', '', 'g'), '\s+', ' ', 'g'), 200) $$;
-- What still gives access, or null.
CREATE FUNCTION pg_temp.still_open() RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  name text;
  many bigint;
  found text[] := '{}';
BEGIN
  FOR name IN SELECT e.name FROM emptied e WHERE to_regclass('public.' || e.name) IS NOT NULL LOOP
    EXECUTE format('SELECT count(*) FROM public.%I', name) INTO many;
    IF many > 0 THEN found := found || (many || ' in ' || name); END IF;
  END LOOP;
  -- A view could show one thing here and another to the API.
  SELECT count(*) INTO many FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind <> 'r'
    AND (c.relname IN (SELECT e.name FROM emptied e) OR c.relname IN ('user', 'invitations', 'webhook_endpoints', 'venues'));
  IF many > 0 THEN found := found || (many || ' that should be a table and is not'); END IF;
  -- The API names no schema, so a table of the same name in one it looks in before public would take the place of ours.
  SELECT count(*) INTO many FROM pg_class ours WHERE ours.relnamespace = 'public'::regnamespace AND ours.relkind = 'r'
    AND 'public' IS DISTINCT FROM (SELECT n.nspname FROM looked, unnest(looked.path) WITH ORDINALITY AS place (schema, turn)
      JOIN pg_namespace n ON n.nspname = place.schema JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = ours.relname ORDER BY place.turn LIMIT 1);
  IF many > 0 THEN found := found || (many || ' read from outside public'); END IF;
  SELECT count(*) INTO many FROM public."user" u WHERE u.first_signup OR right(u.email, length(u.id) + 9) <> '.' || u.id || '.invalid';
  IF many > 0 THEN found := found || (many || ' in user'); END IF;
  SELECT count(*) INTO many FROM public.webhook_endpoints w WHERE w.enabled;
  IF many > 0 THEN found := found || (many || ' in webhook_endpoints'); END IF;
  SELECT count(*) INTO many FROM public.venues v WHERE v.notice_address <> '' OR v.resend_api_key IS NOT NULL;
  IF many > 0 THEN found := found || (many || ' in venues'); END IF;
  -- One invitation for each venue, and it is the one made here.
  SELECT count(*) INTO many FROM (SELECT i.id, i.venue_id, i.token_hash FROM public.invitations i WHERE i.redeemed_at IS NULL AND i.revoked_at IS NULL) live
    FULL JOIN opened o USING (id, venue_id, token_hash) WHERE live.id IS NULL OR o.id IS NULL;
  IF many > 0 OR (SELECT count(*) FROM opened) <> (SELECT count(*) FROM public.venues) THEN found := found || (many || ' in invitations'); END IF;
  RETURN nullif(array_to_string(found, ', '), '');
END $$;
DO $$
DECLARE
  venue record;
  item record;
  secret text;
  link_id text;
  audited boolean := EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'membership_audit' AND column_name = 'seq');
  last_seq bigint;
  strange text[] := '{}';
BEGIN
  -- A trigger or a rule could undo what is closed here, or open it again later. OpenCovers has three triggers, on other
  -- tables, and no rule. Anything else is turned off and named. The event triggers go first: they see the next lines.
  FOR item IN SELECT e.evtname AS name FROM pg_event_trigger e WHERE e.evtenabled <> 'D' LOOP
    EXECUTE format('ALTER EVENT TRIGGER %I DISABLE', item.name);
    strange := strange || ('event trigger ' || item.name || ', turned off');
  END LOOP;
  FOR item IN SELECT t.tgrelid::regclass::text AS relation, t.tgname AS name, 'TRIGGER' AS kind
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND t.tgenabled <> 'D' AND c.relkind IN ('r', 'p')
        AND (t.tgrelid::regclass::text, t.tgname, t.tgfoid::regproc::text) NOT IN (
          ('public.reservations', 'reservations_allocations_follow', 'public.table_allocations_follow_reservation'),
          ('public.reservations', 'reservations_contact_key_follows', 'public.contact_key_follows_contact'),
          ('public.table_allocations', 'table_allocations_follow_reservation', 'public.table_allocations_follow_reservation'))
    UNION ALL SELECT r.ev_class::regclass::text, r.rulename, 'RULE'
      FROM pg_rewrite r JOIN pg_class c ON c.oid = r.ev_class WHERE r.ev_enabled <> 'D' AND c.relkind IN ('r', 'p') LOOP
    EXECUTE format('ALTER TABLE %s DISABLE %s %I', item.relation, item.kind, item.name);
    strange := strange || (lower(item.kind) || ' ' || item.name || ' on ' || item.relation || ', turned off');
  END LOOP;
  -- A function does nothing until something calls it, and there are more ways to call one than can be turned off here.
  FOR item IN SELECT p.oid::regprocedure::text AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\_%'
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
        AND (p.oid::regprocedure::text, md5(p.prosrc)) NOT IN (
          ('public.table_allocations_follow_reservation()', '8337301204d6fcafbd392f7f10aa4bd4'),
          ('public.contact_key_follows_contact()', '1a6dd70ff2d9922b5383f5ee8ba263fc')) LOOP
    strange := strange || ('function ' || item.name || ', still there');
  END LOOP;
  FOR item IN SELECT n.nspname AS name FROM pg_namespace n WHERE n.nspname NOT IN ('public', 'drizzle', 'information_schema') AND n.nspname NOT LIKE 'pg\_%'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_namespace'::regclass AND d.objid = n.oid AND d.deptype = 'e') LOOP
    strange := strange || ('schema ' || item.name || ', still there');
  END LOOP;
  -- Only the name of a setting: its value can be a secret.
  FOR item IN SELECT DISTINCT split_part(one, '=', 1) AS name FROM pg_db_role_setting s, unnest(s.setconfig) one
      WHERE s.setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database())) LOOP
    strange := strange || ('setting ' || item.name || ' kept in PostgreSQL, still there');
  END LOOP;
  FOR item IN SELECT r.rolname AS name FROM pg_roles r WHERE r.rolcanlogin AND r.rolname <> current_user LOOP
    strange := strange || ('PostgreSQL user ' || item.name || ', still there');
  END LOOP;
  IF strange <> '{}' THEN
    INSERT INTO said (line) VALUES (''), ('THIS DATABASE HOLDS THINGS THAT OPENCOVERS DID NOT PUT THERE:');
    INSERT INTO said (line) SELECT '  ' || pg_temp.plain(one) FROM unnest(strange) one;
    INSERT INTO said (line) VALUES ('If you do not know whose they are, somebody has written in it: see "A copy you cannot trust" in docs/hardening.md');
  END IF;

  FOR venue IN SELECT * FROM public.venues ORDER BY name, id LOOP
    INSERT INTO said (line) VALUES (''), (coalesce(nullif(pg_temp.plain(venue.name), ''), 'Venue with no name') || ' (' || pg_temp.plain(venue.id) || ')');
    TRUNCATE noted;

    -- The people. Those of an earlier closing are listed again, for when its report was lost.
    INSERT INTO noted (action, target, role)
      SELECT 'member_removed', user_id, role FROM public.venue_memberships WHERE venue_id = venue.id ORDER BY user_id;
    INSERT INTO noted (action, invitation, role)
      SELECT 'invite_revoked', id, role FROM public.invitations
      WHERE venue_id = venue.id AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > now() ORDER BY id;
    UPDATE public.invitations SET revoked_at = now() WHERE venue_id = venue.id AND redeemed_at IS NULL AND revoked_at IS NULL;

    link_id := gen_random_uuid();
    secret := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    INSERT INTO public.invitations (id, venue_id, role, token_hash, expires_at)
      VALUES (link_id, venue.id, 'admin', encode(sha256(convert_to(secret, 'UTF8')), 'hex'), now() + interval '72 hours');
    INSERT INTO opened VALUES (link_id, venue.id, encode(sha256(convert_to(secret, 'UTF8')), 'hex'));
    INSERT INTO noted (action, invitation, role) VALUES ('invited', link_id, 'admin');
    INSERT INTO said (line) VALUES
      ('  Link for the owner. It works once, until ' || to_char((now() + interval '72 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC:'),
      ('    ' || current_setting('oc.site') || '/#/invite?token=' || link_id || '.' || secret),
      ('  Who had access when the copy was made. Look at each one before you invite them again: somebody here may have left since, or had less permission:');

    IF audited THEN
      INSERT INTO said (line)
        SELECT '    ' || rpad(role, 6) || ' ' || email || ' (' || name || ')' FROM (
          SELECT DISTINCT ON (email) * FROM (
            SELECT n.role, pg_temp.plain(replace(u.email, '.' || u.id || '.invalid', '')) AS email, pg_temp.plain(u.name) AS name, now() AS at
              FROM noted n JOIN public."user" u ON u.id = n.target
            UNION ALL
            SELECT a.role, pg_temp.plain(replace(u.email, '.' || u.id || '.invalid', '')), pg_temp.plain(u.name), a.occurred_at
              FROM public.membership_audit a JOIN public."user" u ON u.id = a.target_user_id
              WHERE a.venue_id = venue.id AND a.action = 'member_removed' AND a.actor_user_id IS NULL AND a.occurred_at > now() - interval '72 hours'
          ) people ORDER BY email, at DESC
        ) latest ORDER BY role, email;

      INSERT INTO public.venue_sequences AS s (venue_id, name, last_value) VALUES (venue.id, 'audit', (SELECT count(*) FROM noted))
        ON CONFLICT (venue_id, name) DO UPDATE SET last_value = s.last_value + excluded.last_value
        RETURNING s.last_value INTO last_seq;
      INSERT INTO public.membership_audit (venue_id, seq, action, target_user_id, invitation_id, role)
        SELECT venue.id, last_seq - (SELECT count(*) FROM noted) + row_number() OVER (ORDER BY n), action, target, invitation, role FROM noted ORDER BY n;
    ELSE
      INSERT INTO said (line)
        SELECT '    ' || rpad(n.role, 6) || ' ' || pg_temp.plain(u.email) || ' (' || pg_temp.plain(u.name) || ')'
        FROM noted n JOIN public."user" u ON u.id = n.target ORDER BY n.role, u.email;
    END IF;

    -- What works with nobody signed in.
    FOR item IN SELECT k.principal, k.role FROM public.api_keys k JOIN public.grants g ON g.key_hash = k.hash WHERE g.venue_id = venue.id ORDER BY 1, 2 LOOP
      INSERT INTO said (line) VALUES ('  API key deleted. Make a new one where it was used: ' || pg_temp.plain(item.principal) || ' (' || item.role || ')');
    END LOOP;
    FOR item IN SELECT id, substring(url FROM '^https?://(?:[^/@]*@)?([^/?#]+)') AS host FROM public.webhook_endpoints WHERE venue_id = venue.id AND enabled ORDER BY url LOOP
      INSERT INTO said (line) VALUES ('  Webhook turned off. If it is still yours, delete it and make it again: ' || pg_temp.plain(coalesce(item.host, 'no address') || ' (' || item.id || ')'));
    END LOOP;
    IF venue.notice_address <> '' THEN
      INSERT INTO said (line) VALUES ('  Notices of new bookings are off. They went to ' || pg_temp.plain(venue.notice_address) || '. Set the address again in Settings, General, Notice address');
    END IF;
    IF venue.resend_api_key IS NOT NULL THEN
      INSERT INTO said (line) VALUES ('  The venue''s own mail account is off. It sent as ' || coalesce(nullif(pg_temp.plain(venue.from_email), ''), 'no address')
        || '. Set its key and the sender again in Settings, General. Until then, with Guest email on Default, guests usually get no mail (docs/hardening.md#access-after-a-restore). With On, they get it from the account of this server if it has one');
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM public.grants WHERE venue_id = '*') THEN
    INSERT INTO said (line) VALUES (''), ('The whole server');
    FOR item IN SELECT k.principal, k.role FROM public.api_keys k JOIN public.grants g ON g.key_hash = k.hash WHERE g.venue_id = '*' ORDER BY 1, 2 LOOP
      INSERT INTO said (line) VALUES ('  API key deleted. Make a new one where it was used: ' || pg_temp.plain(item.principal) || ' (' || item.role || ')');
    END LOOP;
  END IF;

  FOR item IN SELECT e.name FROM emptied e WHERE to_regclass('public.' || e.name) IS NOT NULL LOOP
    EXECUTE format('DELETE FROM public.%I', item.name);
  END LOOP;
  UPDATE public."user" SET first_signup = false WHERE first_signup;
  UPDATE public."user" SET email = email || '.' || id || '.invalid' WHERE right(email, length(id) + 9) <> '.' || id || '.invalid';
  UPDATE public.webhook_endpoints SET enabled = false, last_error = 'closed after a restore' WHERE enabled;
  UPDATE public.venues SET notice_address = '' WHERE notice_address <> '';
  UPDATE public.venues SET resend_api_key = NULL, from_email = '' WHERE resend_api_key IS NOT NULL;
  IF pg_temp.still_open() IS NOT NULL THEN RAISE EXCEPTION 'access is still open: %', pg_temp.still_open(); END IF;
END $$;
SELECT line FROM said ORDER BY n;
COMMIT;
SELECT 'closed' WHERE pg_temp.still_open() IS NULL;
SQL
  ) && [[ $access == *$'\nclosed' ]] && access=${access%$'\nclosed'}
}
held() { [[ $access == *$'\nTHIS DATABASE HOLDS THINGS '* ]]; }
# Not a success, so that the block of the guide does not go on to start the service.
hold() {
  if held; then fail "everything above is done, but do not start the service yet. $live_db holds things that OpenCovers did not put there, listed above. If all of them are yours, start it: $here up -d. If not, see 'A copy you cannot trust' in docs/hardening.md"; fi
}
say_access() {
  echo
  if [ "$changed" = unknown ]; then
    cat <<TXT
IT IS NOT KNOWN WHICH DATABASE IS IN PLACE, so do not take any access as closed. If it is the copy, these are its links.
If it is the database from before, it keeps the access it had and these links do not work. Look first, as said below.
TXT
  else
    cat <<TXT
ACCESS IS CLOSED, and counted: nothing is left of the accounts, passwords, invitations, API keys, connected agents and
webhooks of the copy. The links guests hold, to a booking or to the waitlist of the copy, still work.

BOOKINGS AND GUESTS CAME BACK AS THEY WERE IN THE COPY. What was booked, changed or cancelled between the copy and the
restore is not here, and those guests do not know. Look for it before the next service:
docs/hardening.md#access-after-a-restore says where.
TXT
  fi
  if held; then first="Look first at what this database holds that OpenCovers did not put there, below. Only if all of it is yours, start the service"; else first="Start the service"; fi
  cat <<TXT

  1. $first: $here up -d
  2. Give each owner their link by a private way, and to nobody else: whoever opens it is an admin of the venue. The owner
     opens it and signs up, with their usual email if they like, and a new password.
  3. The owner opens Team and invites each person who still works there, with the permission they have today. From one
     network only 5 people sign up in an hour, the owner among them. For a bigger team, raise the limit first:
     docs/hardening.md#access-after-a-restore says how.

These links are not shown again. If you lose them, stop the API and run: scripts/restore.sh -f $compose -e $envfile -C
$access

TXT
}
say_next() {
  cat <<TXT

After a restore, before the venue uses this database (docs/hardening.md#restore):
  1. List the erasures made since the dump's date, from each venue's register of rights requests.
  2. Run each of them again, in order (POST /v1/venues/{venueId}/erasure or the MCP tool reservation.erasure).
  3. Let retention run (hourly, or restart the API) so it expires and seals what passed its period.
  4. Write in the venue's register that the restore happened and which erasures you replayed.
TXT
}
# A mail that was waiting when the dump was made may have left since, or be for a guest erased since. None may leave by
# itself: the venue sees which bookings to check (ADR-0060).
stop_mails() {
  psql_in "$1" <<'SQL'
DO $$ BEGIN
  IF to_regclass('public.email_outbox') IS NOT NULL THEN
    UPDATE public.email_outbox SET state = 'uncertain', last_error = 'restored', finished_at = now() WHERE state = 'pending';
  END IF;
END $$;
SQL
}

here="docker compose -f $compose --env-file $envfile"
# For -L and -C, which have to be the only ones that use the live database.
refuse_in_use() {
  local using
  using=$(psql_admin -c "SELECT count(*) FROM pg_stat_activity WHERE datname = '$live_db' AND backend_type = 'client backend'") && [ -n "$using" ] \
    || fail "the database server stopped answering. Nothing was changed"
  [ "$using" = 0 ] || fail "something is connected to $live_db. Stop the API first: $here stop api web. If it is stopped, a backup may be running: wait until it ends. Nothing was changed"
}
# The copy is made in $target. With -L that name is this script's own, so what a cut run left there can go.
target=$newdb replaced="" making=0 finished=0 changed=no kept=""
if [ "$live" = "1" ]; then target=${live_db}_restoring; fi

on_exit() {
  # A signal can arrive when bash has started a command, such as one side of a pipe, and does not wait for it yet. Then it
  # waits here, and the first command of this function ends with the status of that one, not with its own.
  : || true
  [ "$finished" = 0 ] || return 0
  trap '' INT TERM HUP
  if [ "$making" = 1 ] && ! drop "$target"; then
    log "$target was left half made and holds guest data. Delete it: $here exec db dropdb --force -U $db_user $target" >&2
  fi
  [ "$live" = "1" ] || return 0
  case "$changed" in
    no) log "NOT CHANGED: this run did not touch the live database. $live_db is the same one as before. Correct the cause and run this again, or go on with it: $here up -d$kept" >&2 ;;
    yes)
      say_access
      log "CHANGED: $live_db is now the restored copy, whole and checked, but the server has stopped answering. The database from before is $replaced, if it is still there. Start the service: $here up -d. Then delete the one from before, which holds guest data: $here exec db dropdb --if-exists --force -U $db_user $replaced" >&2 ;;
    *)
      say_access
      log "NOT KNOWN: the server stopped answering during the change, so $live_db is either the database from before or the restored copy, whole in both cases. Do not start the API yet. Look: $here up -d --wait db, and then $here exec db psql -U $db_user -d postgres -l. $tell. To put the copy in place, run this again: it deletes neither until the new copy is known to be good. The links above work only if $live_db is the copy" >&2 ;;
  esac
}
trap on_exit EXIT

if [ "$close_only" = 1 ]; then
  finished=1
  again="Nothing is left half done, and it is safe to run this again"
  found=$(oid_of "$live_db") || fail "the database server does not answer. Start it: $here up -d --wait db"
  [ "$found" != none ] || fail "there is no database $live_db"
  refuse_in_use
  [ "$(psql_in "$live_db" -c "SELECT count(*) > 0 FROM public.venues" < /dev/null)" = t ] || fail "$live_db is not an OpenCovers database with a venue. Nothing was changed"
  # Nothing of this can be undone.
  who=$(psql_in "$live_db" -c "SELECT count(*) FROM public.account" < /dev/null) && [ -n "$who" ] || fail "the database server stopped answering. Nothing was changed"
  echo "This puts everybody out of $live_db ($who accounts) and deletes its API keys and the mail accounts of its venues. It cannot be undone."
  read -rp 'Write yes to go on: ' answer || true
  [ "$answer" = yes ] || fail "nothing was changed: the answer was not yes"
  stop_mails "$live_db" || fail "the mails that were waiting could not be stopped. $again"
  close_access "$live_db" || fail "the access of $live_db could not be closed (the reason is above). Do not start the API yet. $again"
  say_access
  say_next
  log "access closed in $live_db"
  hold
  exit 0
fi

[ -f "$dump" ] || fail "dump not found: $dump"
if [ "$keyfile" != "-" ] && [ ! -f "$keyfile" ]; then fail "key file not found: $keyfile"; fi
case "$newdb" in
  ''|[0-9]*|*[!a-z0-9_]*) fail "database name must be lowercase letters, digits and underscores, not starting with a digit" ;;
esac
if [ "$newdb" = "$live_db" ] && [ "$live" != "1" ]; then
  fail "'$newdb' is the live database. Restore into a new one (default opencovers_restore) on a spare machine, or pass -L to put the copy in its place"
fi
if [ "$live" = "1" ]; then newdb=$live_db; fi
command -v age >/dev/null 2>&1 || fail "age is not installed (apt install age)"
if [ "$keyfile" != "-" ] && grep -q AGE-SECRET-KEY- "$keyfile" && ! age-keygen -y "$keyfile" > /dev/null; then
  fail "the private key in $keyfile was not copied whole (age-keygen says why above). The dump was not looked at. Copy the key again"
fi

start=$(date +%s)
exists=$(oid_of "$target") || fail "the database server does not answer. Start it: $here up -d --wait db"
if [ "$live" = "1" ]; then
  refuse_in_use
  earlier=$(replaced_names) && drop "$target" || fail "the database server stopped answering"
  if [ "$earlier" != none ]; then
    kept=". The database from before an earlier run is still here: $earlier"
    log "an earlier run ended after its change, so $live_db is the copy it restored. The database from before it is still here, and stays until this copy is in place: $earlier"
  fi
else
  [ "$exists" = none ] || fail "database $newdb already exists. Pick another name with -n, or drop it first"
fi

# A full disk stops PostgreSQL, and the live database with it. The copy takes about what the live database does, or nine
# times its dump (measured on 150,000 bookings), and while it is written PostgreSQL's log takes up to twice that, 1 GB at most.
size_kb=$(psql_admin -c "SELECT coalesce(max(pg_database_size(oid)), 0) / 1024 FROM pg_database WHERE datname = '$live_db'") || size_kb=0
dump_kb=$(( $(wc -c < "$dump") * 9 / 1024 ))
if [ "$dump_kb" -gt "$size_kb" ]; then size_kb=$dump_kb; fi
log_kb=$(( size_kb * 2 ))
if [ "$log_kb" -gt 1048576 ]; then log_kb=1048576; fi
need_kb=$(( size_kb + log_kb ))
free_kb=$(oc exec -T db df -Pk "$(psql_admin -c "SHOW data_directory")" < /dev/null | awk 'NR == 2 { print $4 }') || free_kb=""
if [[ ! $free_kb =~ ^[0-9]+$ ]]; then
  log "could not read how much disk is free. The copy needs about $(( need_kb / 1024 + 1 )) MB"
elif [ "$free_kb" -lt "$need_kb" ]; then
  fail "not enough disk: the copy needs about $(( need_kb / 1024 + 1 )) MB beside what there is now, and $(( free_kb / 1024 )) MB are free. Free some or enlarge the disk, or restore on another machine"
fi

making=1
oid=$(psql_admin -c "CREATE DATABASE \"$target\" OWNER \"$db_user\"" -c "SELECT oid FROM pg_database WHERE datname = '$target'")
[ -n "$oid" ] || fail "the database server stopped answering"

log "restoring $(basename "$dump") into $target. What a copy holds can run as it is restored, so use only one from before anybody got into the server"
ends=() acl=()
# A PostgreSQL user made by hand does not keep its permission on the copy, and one that is not here does not stop the restore.
if [ "$live" = "1" ]; then acl=(--no-acl); fi
age -d -i "$keyfile" "$dump" | oc exec -T db pg_restore -U "$db_user" -d "$target" --no-owner ${acl[@]+"${acl[@]}"} --exit-on-error || ends=("${PIPESTATUS[@]}")
# 141: age was cut off because pg_restore had already stopped.
case "${ends[0]:-0}" in
  0 | 141) [ "${#ends[@]}" = 0 ] || fail "the dump opens with this key, but PostgreSQL could not restore it whole (its message is above). It is not a database dump, it was damaged before it was encrypted, or the disk filled up. Try an earlier dump" ;;
  *) fail "the dump cannot be read whole (age says why above). With 'no identity matched' it is the wrong key, and with 'malformed secret key' the key was not copied whole. Otherwise the file is cut or damaged: fetch it again, or use an earlier one" ;;
esac

stop_mails "$target" || fail "the mails that were waiting in the dump could not be stopped"

log "Row counts per table (counts only):"
psql_in "$target" -F ' ' < /dev/null -c "
  SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text
  FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1"

if [ "$live" = "1" ]; then
  # A live database that cannot be read, which may be why it is being replaced, names no venue.
  live_venues=$(psql_in "$live_db" -c "SELECT coalesce(json_agg(id), '[]') FROM public.venues" < /dev/null 2> /dev/null) || live_venues='[]'
  whose=$(psql_in "$target" -v live="$live_venues" <<'SQL'
SELECT CASE
  WHEN NOT EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations) OR NOT EXISTS (SELECT 1 FROM public.venues) THEN 'empty'
  WHEN :'live' <> '[]' AND NOT EXISTS (SELECT 1 FROM public.venues WHERE id IN (SELECT json_array_elements_text(:'live'))) THEN 'another'
  ELSE 'ours' END;
SQL
  ) || fail "the dump is not of an OpenCovers database. Check that -i names the right file"
  case "$whose" in
    ours) ;;
    another) fail "the dump is of another instance: it has none of the venues of $live_db. Check that -i names the right file. If you do mean to replace $live_db with it, delete $live_db yourself first and run this again" ;;
    *) fail "the dump holds no venue. Check that -i names the right file" ;;
  esac

  # Before the copy takes its place, so it is never open to who had access the day it was made.
  close_access "$target" || fail "the access in the copy could not be closed (the reason is above). Somebody may have written in the database it came from: see 'A copy you cannot trust' in docs/hardening.md"

  before=$(oid_of "$live_db") || fail "the database server stopped answering"
  # The server gives each copy a number of its own, so the name is unique.
  replaced=${live_db}_replaced_$(date -u +%Y%m%d_%H%M%S)_$oid
  # From here to the end the script does not stop at a signal. The docker client does, and takes the answer with it.
  trap '' INT TERM HUP
  making=0 changed=unknown
  tell="If $replaced is in the list, that is the database from before and $live_db is the copy. If it is not, $live_db is the database from before"
  [ "$before" != none ] || tell="There was no database from before: if $live_db is in the list, it is the copy"
  # PostgreSQL does not rename a database that somebody uses, so whoever has connected to the live one meanwhile stops this.
  swap=(-c BEGIN -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$target'")
  if [ "$before" != none ]; then swap+=(-c "ALTER DATABASE \"$live_db\" RENAME TO \"$replaced\""); fi
  # The division fails, and undoes the change, if another run put its own database under that name meanwhile.
  swap+=(-c "ALTER DATABASE \"$target\" RENAME TO \"$live_db\"" \
    -c "SELECT 1 / count(*) FROM pg_database WHERE datname = '$live_db' AND oid = $oid" -c COMMIT -c "SELECT 'changed'")
  if [[ $(psql_admin "${swap[@]}") == *changed ]]; then
    changed=yes
  else
    insist settle || fail "the copy is whole, but the server does not say whether it took the place of $live_db"
    if [ "$now" = "$oid" ]; then
      changed=yes
    else
      changed=no
      fail "the copy is whole, but it did not take the place of $live_db: this run was cut, or something is still connected to it (the reason is above). Stop the API ($here stop api web) and run this again"
    fi
  fi
  insist drop_replaced || fail "the copy took the place of $live_db, but the database from before could not be deleted"
fi
finished=1
secs=$(( $(date +%s) - start ))
log "restored in ${secs}s into $newdb"
if [ "$live" = "1" ]; then
  say_access
else
  cat <<TXT

This copy is only to look at. It still opens to everyone who had access when it was made. To use it, run this again with
-L. Do not rename it to $live_db by hand. If somebody already did, stop the API and run:
  scripts/restore.sh -f $compose -e $envfile -C
TXT
fi

say_next
echo "Drill record: time to restore ${secs}s, dump size $(wc -c < "$dump" | tr -d ' ') bytes, rows checked above."
hold
