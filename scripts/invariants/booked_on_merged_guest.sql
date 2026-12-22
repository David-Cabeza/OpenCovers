-- A merged guest holds no booking.
select r.id, r.guest_id from reservations r join guests g on g.id = r.guest_id where g.merged_into is not null
