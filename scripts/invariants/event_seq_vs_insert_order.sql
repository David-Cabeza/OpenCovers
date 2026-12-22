-- A later event of a venue never has a lower id.
-- One pass per venue: comparing every pair of events grows with the square and would eat the drill's time.
select venue_id, seq, id, max_earlier_id from (select venue_id, seq, id, max(id) over (partition by venue_id order by seq rows between unbounded preceding and 1 preceding) as max_earlier_id from events) e where max_earlier_id > id
