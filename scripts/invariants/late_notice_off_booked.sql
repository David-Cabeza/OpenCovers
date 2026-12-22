-- Only a booked reservation carries a late notice.
-- drill: warn. Rows stored before ADR-0048 may break it: constraint reservations_late_only_booked stays NOT VALID over them and new writes are refused.
select id, status, late_minutes from reservations where late_minutes is not null and status <> 'booked'
