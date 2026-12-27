-- Stop the API before this runs, as scripts/update.sh and docker compose do. It holds the three tables until it commits.
-- docs/deploy.md says how long that takes and what going back to the release before it means.
--
-- `contact_key` is the contact as it was read when the row was written (ADR-0003). This fills it where the stored data
-- gives one answer. The rest stay null, and are read with the country the venue has when they are compared.
ALTER TABLE "reservations" ADD COLUMN "contact_key" text;--> statement-breakpoint
ALTER TABLE "waitlist" ADD COLUMN "contact_key" text;--> statement-breakpoint
-- What an erasure counted and left, so that a repeat counts it again. A row or a guest record goes from it with its contact.
ALTER TABLE "guest_audit" ADD COLUMN "left_ids" text[];--> statement-breakpoint
CREATE INDEX "idx_guest_audit_left" ON "guest_audit" USING btree ("venue_id") WHERE "guest_audit"."left_ids" IS NOT NULL;--> statement-breakpoint
-- A release without the column empties the contact of an erased booking and leaves this one, so the database empties it.
-- Waitlist entries are deleted, never emptied.
CREATE FUNCTION "contact_key_follows_contact"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.contact_key := NULL;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "reservations_contact_key_follows" BEFORE INSERT OR UPDATE ON "reservations"
  FOR EACH ROW WHEN (NEW."guest_contact" = '' AND NEW."contact_key" IS NOT NULL) EXECUTE FUNCTION "contact_key_follows_contact"();--> statement-breakpoint
-- A restored database has no statistics until PostgreSQL gathers them, and without them the last statement is far slower.
ANALYZE "reservations";--> statement-breakpoint
ANALYZE "guests";--> statement-breakpoint
ANALYZE "guest_audit";--> statement-breakpoint
-- A guest no merge ever touched: a booking that links to it has its contact.
UPDATE "reservations" r
SET "contact_key" = CASE WHEN strpos(r."guest_contact", '@') > 0 THEN g."email" ELSE g."phone" END
FROM "guests" g
WHERE g."id" = r."guest_id" AND g."venue_id" = r."venue_id" AND NOT r."erased" AND r."guest_contact" <> ''
  AND NOT EXISTS (SELECT 1 FROM "guest_audit" a WHERE a."venue_id" = g."venue_id" AND a."guest_id" = g."id" AND a."action" = 'merged')
  AND NOT EXISTS (SELECT 1 FROM "guest_audit" a WHERE a."venue_id" = g."venue_id" AND a."target_guest_id" = g."id" AND a."action" = 'merged');--> statement-breakpoint
-- A guest that merges joined to others: the contact belongs to one of them. It is filled when the merge history knows
-- every one of them still, and only one has that email, or a phone with the same last digits, which every way of typing
-- a phone keeps. Letters can be an extension, so a text with letters is left out.
WITH RECURSIVE edges (venue_id, a, b) AS (
  SELECT venue_id, guest_id, target_guest_id FROM "guest_audit" WHERE action = 'merged' AND target_guest_id IS NOT NULL
  UNION
  SELECT venue_id, target_guest_id, guest_id FROM "guest_audit" WHERE action = 'merged' AND target_guest_id IS NOT NULL
), joined (venue_id, root, id) AS (
  SELECT venue_id, a, a FROM edges
  UNION
  SELECT j.venue_id, j.root, e.b FROM joined j JOIN edges e ON e.venue_id = j.venue_id AND e.a = j.id
), whole AS (
  SELECT j.venue_id, j.root
  FROM joined j LEFT JOIN "guests" g ON g.id = j.id AND g.venue_id = j.venue_id
  GROUP BY j.venue_id, j.root
  HAVING bool_and(coalesce(g.email, g.phone) IS NOT NULL)
), settled (id, contact_key) AS (
  SELECT r.id, min(m.contact)
  FROM "reservations" r
  JOIN whole w ON w.venue_id = r.venue_id AND w.root = r.guest_id
  JOIN joined j ON j.venue_id = w.venue_id AND j.root = w.root
  JOIN "guests" g ON g.id = j.id AND g.venue_id = j.venue_id
  CROSS JOIN LATERAL (
    SELECT g.email WHERE g.email = lower(normalize(btrim(r.guest_contact), NFC))
    UNION ALL
    SELECT g.phone WHERE r.guest_contact ~ '^[0-9+() ./-]+$'
      AND right(g.phone, 4) = right(regexp_replace(r.guest_contact, '[^0-9]', '', 'g'), 4)
  ) AS m(contact)
  WHERE NOT r.erased AND r.contact_key IS NULL
  GROUP BY r.id
  HAVING count(DISTINCT m.contact) = 1
)
UPDATE "reservations" r SET "contact_key" = s.contact_key FROM settled s WHERE s.id = r.id;
