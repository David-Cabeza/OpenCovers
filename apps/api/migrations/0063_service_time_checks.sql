-- C8: the database refuses a service time or a slot interval the engine cannot use, whatever path writes it.
-- Before C8 bounded them the API took any string as a service time and any positive integer as the interval, so
-- stored rows are repaired first, the same way on every instance.
--
-- Slot interval: 0 or less (only a write that skipped the API) becomes the default 15, and more than 240 becomes 240.
UPDATE "venues" SET "slot_interval_minutes" = CASE WHEN "slot_interval_minutes" < 1 THEN 15 ELSE 240 END
WHERE "slot_interval_minutes" < 1 OR "slot_interval_minutes" > 240;--> statement-breakpoint
-- Service times: `H:MM` and `HH:MM:SS`, which toMinutes read before C8 bounded it, become the `HH:MM` they meant
-- (`9:00` is `09:00`, `19:00:00` is `19:00`). Any other value is left as it is: the engine reads it as no slots.
UPDATE "services" SET "open_start" = lpad(split_part("open_start", ':', 1), 2, '0') || ':' || split_part("open_start", ':', 2)
WHERE "open_start" !~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$'
  AND "open_start" ~ '^[0-9]{1,2}:[0-5][0-9](:[0-5][0-9])?$'
  AND lpad(split_part("open_start", ':', 1), 2, '0') || ':' || split_part("open_start", ':', 2) ~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$';--> statement-breakpoint
UPDATE "services" SET "open_end" = lpad(split_part("open_end", ':', 1), 2, '0') || ':' || split_part("open_end", ':', 2)
WHERE "open_end" !~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$'
  AND "open_end" ~ '^[0-9]{1,2}:[0-5][0-9](:[0-5][0-9])?$'
  AND lpad(split_part("open_end", ':', 1), 2, '0') || ':' || split_part("open_end", ':', 2) ~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$';--> statement-breakpoint
-- The service checks are added NOT VALID, so a row the repair could not read does not stop the migration; every
-- new write is checked all the same. They are validated here when no such row is left. On an instance where one
-- is left, fix or delete that service (POST or DELETE /v1/venues/{venueId}/services) and run VALIDATE CONSTRAINT.
ALTER TABLE "services" ADD CONSTRAINT "services_open_start" CHECK ("services"."open_start" ~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$') NOT VALID;--> statement-breakpoint
ALTER TABLE "services" ADD CONSTRAINT "services_open_end" CHECK ("services"."open_end" ~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$') NOT VALID;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "services"
    WHERE "open_start" !~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$' OR "open_end" !~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$'
  ) THEN
    ALTER TABLE "services" VALIDATE CONSTRAINT "services_open_start";
    ALTER TABLE "services" VALIDATE CONSTRAINT "services_open_end";
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "venues" ADD CONSTRAINT "venues_slot_interval" CHECK ("venues"."slot_interval_minutes" BETWEEN 1 AND 240);
