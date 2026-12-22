-- A reservation has one of the five statuses.
-- drill: warn. Rows stored before ADR-0048 may break it: constraint reservations_status stays NOT VALID over them and new writes are refused.
select id, status from reservations where status not in ('booked','seated','attended','no_show','cancelled')
