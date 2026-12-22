-- The venue's feed counter is at or above every event it numbered.
select e.venue_id, max(e.seq) as max_seq, s.last_value from events e left join venue_sequences s on s.venue_id = e.venue_id and s.name = 'events' group by e.venue_id, s.last_value having s.last_value is null or max(e.seq) > s.last_value
