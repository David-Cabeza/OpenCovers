-- Each build blocks writes to its table until the migration commits. The tables are in the order a booking writes them
-- (guests, reservations, table_allocations, idempotency_keys, events), so a booking made while this runs waits
-- instead of deadlocking with it. CONCURRENTLY is not possible: Drizzle applies the pending migrations in one transaction.
CREATE INDEX "idx_guests_venue_merged_into" ON "guests" USING btree ("venue_id","merged_into") WHERE "guests"."merged_into" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_reservations_venue_owner" ON "reservations" USING btree ("venue_id","owner_principal","starts_at");--> statement-breakpoint
CREATE INDEX "idx_reservations_venue_ends_at" ON "reservations" USING btree ("venue_id","ends_at");--> statement-breakpoint
CREATE INDEX "idx_allocations_venue_active_end" ON "table_allocations" USING btree ("venue_id","ends_at") WHERE "table_allocations"."active";--> statement-breakpoint
CREATE INDEX "idx_idempotency_venue_reservation" ON "idempotency_keys" USING btree ("venue_id","reservation_id");--> statement-breakpoint
CREATE INDEX "idx_events_venue_reservation" ON "events" USING btree ("venue_id","reservation_id");
