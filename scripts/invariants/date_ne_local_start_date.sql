-- The stored date is the venue-local date of the start.
-- drill: warn. A time zone database update, or an operator changing venues.timezone, moves the local date of a booking near midnight.
select r.id, r.date, r.starts_at, v.timezone, (r.starts_at at time zone v.timezone)::date as local_date from reservations r join venues v on v.id = r.venue_id where v.timezone in (select name from pg_timezone_names) and r.date <> (r.starts_at at time zone v.timezone)::date
