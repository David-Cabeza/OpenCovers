-- A seated waitlist entry names a reservation of its venue.
-- drill: warn. Rows stored before ADR-0048 may break it: constraint waitlist_seated_reservation stays NOT VALID over them and new writes are refused.
select w.id, w.reservation_id from waitlist w where w.status = 'seated' and not exists (select 1 from reservations r where r.id = w.reservation_id and r.venue_id = w.venue_id)
