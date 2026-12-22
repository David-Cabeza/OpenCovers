-- A later event of a venue never has a lower id.
select e1.venue_id, e1.seq, e1.id, e2.seq as seq2, e2.id as id2 from events e1 join events e2 on e1.venue_id = e2.venue_id and e1.seq < e2.seq and e1.id > e2.id
