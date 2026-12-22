-- A merged guest points at a guest of the same venue.
select g.id, g.merged_into from guests g where g.merged_into is not null and not exists (select 1 from guests t where t.id = g.merged_into and t.venue_id = g.venue_id)
