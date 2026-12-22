-- A cancelled reservation holds no table.
select r.id from reservations r where r.status = 'cancelled' and exists (select 1 from table_allocations a where a.reservation_id = r.id)
