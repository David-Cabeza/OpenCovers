-- ADR-0048: state that only application code enforced is now refused by the database, whatever path writes it.
-- Every check is added NOT VALID: rows already stored are not read, so a row from before the checks cannot stop the
-- API at startup, and every new insert and update is checked all the same. The checks are validated in a later
-- migration, after the operator query of ADR-0048 finds no offending row (the same two steps as 0063).
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_role" CHECK ("api_keys"."role" IN ('read', 'write', 'admin')) NOT VALID;--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_status" CHECK ("reservations"."status" IN ('booked', 'seated', 'attended', 'no_show', 'cancelled')) NOT VALID;--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_party_size" CHECK ("reservations"."party_size" >= 1) NOT VALID;--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_window" CHECK ("reservations"."starts_at" < "reservations"."ends_at") NOT VALID;--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_late_only_booked" CHECK ("reservations"."late_minutes" IS NULL OR "reservations"."status" = 'booked') NOT VALID;--> statement-breakpoint
ALTER TABLE "tables" ADD CONSTRAINT "tables_seats" CHECK ("tables"."seats" >= 1) NOT VALID;--> statement-breakpoint
ALTER TABLE "venue_memberships" ADD CONSTRAINT "venue_memberships_role" CHECK ("venue_memberships"."role" IN ('read', 'write', 'admin')) NOT VALID;--> statement-breakpoint
ALTER TABLE "waitlist" ADD CONSTRAINT "waitlist_status" CHECK ("waitlist"."status" IN ('waiting', 'seated', 'cancelled')) NOT VALID;--> statement-breakpoint
ALTER TABLE "waitlist" ADD CONSTRAINT "waitlist_party_size" CHECK ("waitlist"."party_size" >= 1) NOT VALID;--> statement-breakpoint
ALTER TABLE "waitlist" ADD CONSTRAINT "waitlist_seated_reservation" CHECK ("waitlist"."status" <> 'seated' OR "waitlist"."reservation_id" IS NOT NULL) NOT VALID;
