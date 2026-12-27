-- A cancel clears the allergies and diets of the booking (ADR-0067).
-- drill: warn. A dump from a release before that rule still holds them, and the next retention run clears them.
select id from reservations where status = 'cancelled' and dietary is not null
