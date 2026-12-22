-- An idempotency key never remembers a version the reservation has not reached.
select k.key, k.kind, k.version, r.version as r_version from idempotency_keys k join reservations r on r.id = k.reservation_id and r.venue_id = k.venue_id where k.version > r.version
