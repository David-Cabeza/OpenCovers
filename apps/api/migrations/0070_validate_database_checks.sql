-- ADR-0048, second step: the checks that 0068 added NOT VALID are validated, each one only when no stored row breaks
-- it (as 0063 does). A row that breaks one leaves that check, and only that one, NOT VALID: the migration does not
-- stop, so the API starts. New writes are checked either way. docs/deploy.md tells the operator how to find the
-- check, repair the row and validate it by hand. No row is written here, so no trigger of 0069 is queued and these
-- ALTER TABLEs can run in the same transaction as every earlier migration.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "reservations" WHERE "status" NOT IN ('booked', 'seated', 'attended', 'no_show', 'cancelled')) THEN
    ALTER TABLE "reservations" VALIDATE CONSTRAINT "reservations_status";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "reservations" WHERE "party_size" < 1) THEN
    ALTER TABLE "reservations" VALIDATE CONSTRAINT "reservations_party_size";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "reservations" WHERE NOT ("starts_at" < "ends_at")) THEN
    ALTER TABLE "reservations" VALIDATE CONSTRAINT "reservations_window";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "reservations" WHERE "late_minutes" IS NOT NULL AND "status" <> 'booked') THEN
    ALTER TABLE "reservations" VALIDATE CONSTRAINT "reservations_late_only_booked";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "tables" WHERE "seats" < 1) THEN
    ALTER TABLE "tables" VALIDATE CONSTRAINT "tables_seats";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "waitlist" WHERE "status" NOT IN ('waiting', 'seated', 'cancelled')) THEN
    ALTER TABLE "waitlist" VALIDATE CONSTRAINT "waitlist_status";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "waitlist" WHERE "party_size" < 1) THEN
    ALTER TABLE "waitlist" VALIDATE CONSTRAINT "waitlist_party_size";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "waitlist" WHERE "status" = 'seated' AND "reservation_id" IS NULL) THEN
    ALTER TABLE "waitlist" VALIDATE CONSTRAINT "waitlist_seated_reservation";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "venue_memberships" WHERE "role" NOT IN ('read', 'write', 'admin')) THEN
    ALTER TABLE "venue_memberships" VALIDATE CONSTRAINT "venue_memberships_role";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "api_keys" WHERE "role" NOT IN ('read', 'write', 'admin')) THEN
    ALTER TABLE "api_keys" VALIDATE CONSTRAINT "api_keys_role";
  END IF;
END $$;
