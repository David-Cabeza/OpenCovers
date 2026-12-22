-- A reservation's idempotency key never points at nothing.
select k.key, k.kind, k.reservation_id from idempotency_keys k where k.kind in ('create','modify','modify_unchanged','cancel','status') and not exists (select 1 from reservations r where r.id = k.reservation_id and r.venue_id = k.venue_id)
