-- Stop the API before this runs (scripts/update.sh and docker compose do). Each build blocks writes to its table until
-- the migration commits, and a booking that waits more than 5 s fails with venue_busy.
--
-- For a run against an API that is still writing: a booking writes guests and then reservations, merging and erasing
-- guests write them the other way round, so no order of the builds avoids a deadlock. All four locks are taken before
-- the first build. A try waits 200 ms, less than the 1 s deadlock timeout, and then gives everything back. Every tenth
-- try waits 1.5 s: only a wait past that timeout cancels an autovacuum that holds a table. A write can still lose a
-- deadlock, on such a try or if it had already waited most of a second. Locks kept by an earlier pending migration are
-- not given back. CONCURRENTLY is not possible: Drizzle applies the pending migrations in one transaction.
DO $$
DECLARE
  attempt int := 0;
BEGIN
  LOOP
    attempt := attempt + 1;
    BEGIN
      EXECUTE format('SET LOCAL lock_timeout = %L', CASE WHEN attempt % 10 = 0 THEN '1500ms' ELSE '200ms' END);
      LOCK TABLE "guests", "reservations", "idempotency_keys", "events" IN SHARE MODE;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      PERFORM pg_sleep(0.05);
    END;
  END LOOP;
  SET LOCAL lock_timeout = 0;
END $$;--> statement-breakpoint
CREATE INDEX "idx_guests_venue_merged_into" ON "guests" USING btree ("venue_id","merged_into") WHERE "guests"."merged_into" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_reservations_venue_owner" ON "reservations" USING btree ("venue_id","owner_principal","starts_at");--> statement-breakpoint
CREATE INDEX "idx_reservations_venue_ends_at" ON "reservations" USING btree ("venue_id","ends_at");--> statement-breakpoint
CREATE INDEX "idx_idempotency_venue_reservation" ON "idempotency_keys" USING btree ("venue_id","reservation_id");--> statement-breakpoint
CREATE INDEX "idx_events_venue_reservation" ON "events" USING btree ("venue_id","reservation_id");
