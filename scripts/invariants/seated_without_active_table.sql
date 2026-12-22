-- A seated party holds a table.
select r.id from reservations r where r.status = 'seated' and not exists (select 1 from table_allocations a where a.reservation_id = r.id and a.active)
