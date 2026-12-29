- **Add** in Settings no longer writes over a service with the same name or a table with the same ID and then says it was
  added. It says that one exists and leaves it as it was. The HTTP API has the same as an option: `createOnly` on
  `POST /venues/{venueId}/services` and `POST /venues/{venueId}/tables`, refused with the new code `already_exists`. A call
  without it creates or replaces as before (C79).
- A service chosen for online booking is no longer removed from Settings, which says what to do first. Removing one could
  leave the online booking settings unable to be saved or turned off. A save that does not send the `services` list is
  now taken when the stored list names a deleted service, so a venue already in that state can save again. `DELETE` of a
  service through the HTTP API is as before.
