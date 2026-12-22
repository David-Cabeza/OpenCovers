-- A waitlist entry has one of the three statuses.
-- drill: warn. Rows stored before ADR-0048 may break it: constraint waitlist_status stays NOT VALID over them and new writes are refused.
select id, status from waitlist where status not in ('waiting','seated','cancelled')
