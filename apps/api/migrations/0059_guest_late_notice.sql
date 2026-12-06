ALTER TABLE "reservations" ADD COLUMN "late_minutes" integer;--> statement-breakpoint
ALTER TABLE "reservations" ADD COLUMN "late_reported_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reservations" ADD COLUMN "late_acknowledged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_late_minutes_range" CHECK ("reservations"."late_minutes" IS NULL OR "reservations"."late_minutes" BETWEEN 1 AND 30);--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_late_coherent" CHECK (("reservations"."late_minutes" IS NULL) = ("reservations"."late_reported_at" IS NULL) AND ("reservations"."late_acknowledged_at" IS NULL OR "reservations"."late_minutes" IS NOT NULL));