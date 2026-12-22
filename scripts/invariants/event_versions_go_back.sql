-- Versions only go up: a later event of a reservation never has a lower one.
select e1.reservation_id, e1.seq, e1.version, e2.seq as later_seq, e2.version as later_version from events e1 join events e2 on e1.venue_id = e2.venue_id and e1.reservation_id = e2.reservation_id and e1.seq < e2.seq and e1.version > e2.version
