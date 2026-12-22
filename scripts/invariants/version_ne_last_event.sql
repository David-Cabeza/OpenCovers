-- The reservation carries the version of its last event.
select r.id, r.version, m.v as max_event_version, r.status from reservations r join (select venue_id, reservation_id, max(version) v from events group by 1, 2) m on m.reservation_id = r.id and m.venue_id = r.venue_id where m.v <> r.version
