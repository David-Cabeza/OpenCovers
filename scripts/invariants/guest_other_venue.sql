-- Guests stay inside their venue.
select r.id, r.venue_id, g.venue_id as guest_venue from reservations r join guests g on g.id = r.guest_id where g.venue_id <> r.venue_id
