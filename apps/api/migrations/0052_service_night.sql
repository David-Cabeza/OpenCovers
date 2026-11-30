ALTER TABLE "venues" ADD COLUMN "day_change_time" text DEFAULT '05:00' NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_reservations_venue_starts_at" ON "reservations" USING btree ("venue_id","starts_at");--> statement-breakpoint
ALTER TABLE "venues" ADD CONSTRAINT "venues_day_change_time" CHECK ("venues"."day_change_time" ~ '^(0[0-7]:[0-5][0-9]|08:00)$');