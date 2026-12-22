-- A table allocation is active exactly while its reservation holds the table. Restates the trigger of ADR-0049 on purpose: it catches that trigger missing or disabled.
select a.reservation_id, a.table_id, a.active, r.status from table_allocations a join reservations r on r.id = a.reservation_id where a.active <> (r.status in ('booked','seated'))
