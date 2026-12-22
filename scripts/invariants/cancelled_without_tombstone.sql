-- A cancelled reservation leaves a tombstone.
select r.id from reservations r where r.status = 'cancelled' and not exists (select 1 from tombstones t where t.reservation_id = r.id)
