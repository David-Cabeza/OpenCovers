-- C108: `venues.enabled` blocked nothing before this release, so every venue that exists took bookings from keys and
-- guests whatever it said. Each one goes on taking them. A venue created afterwards starts off, as before.
UPDATE "venues" SET "enabled" = true WHERE "enabled" = false;
