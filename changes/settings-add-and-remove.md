- **Add** in Settings no longer writes over a service with the same name or a table with the same ID and then says it was
  added. It says that one exists and leaves it as it was. The HTTP API has the same as an option: `createOnly` on
  `POST /venues/{venueId}/services` and `POST /venues/{venueId}/tables`, refused with the new code `already_exists`. A call
  without it creates or replaces as before (C79, [ADR-0071](docs/adr/0071-add-without-replacing-and-delete-a-chosen-service.md)).
- A service chosen for online booking is no longer removed from Settings, which says what to do first. Removing one could
  leave the online booking settings unable to be saved or turned off. A save that does not send the `services` list is
  no longer refused for a deleted name in the stored one, so a venue already in that state can turn online booking off, as
  long as the same save does not change the list. `DELETE` of a service through the HTTP API is as before.
- When the removal of a service is confirmed and the browser knows that there is no network, Settings no longer does it
  later by itself: it says that it could not, and the removal has to be repeated when the network is back.
- When the answer to adding a service or a table, or to removing a service, is lost, Settings no longer says that it
  could not be done: it says it could not confirm it, and reads the list again, so what was saved is there.
