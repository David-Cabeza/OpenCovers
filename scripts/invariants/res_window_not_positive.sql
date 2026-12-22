-- A reservation ends after it starts.
-- drill: warn. Rows stored before ADR-0048 may break it: constraint reservations_window stays NOT VALID over them and new writes are refused.
select id, starts_at, ends_at, status from reservations where not (starts_at < ends_at)
