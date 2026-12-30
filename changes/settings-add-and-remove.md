- **Add** in Settings no longer writes over a service with the same name or a table with the same ID and then says it was
  added. It says that one exists and leaves it as it was. The HTTP API has the same as an option: `createOnly` on
  `POST /venues/{venueId}/services` and `POST /venues/{venueId}/tables`, refused with the new code `already_exists`. A call
  without it creates or replaces as before (C79, [ADR-0071](docs/adr/0071-add-without-replacing-and-delete-a-chosen-service.md)).
- A service chosen for online booking is no longer removed from Settings, which says what to do first. Removing one could
  leave the online booking settings unable to be saved or turned off. A save that does not send the `services` list is
  no longer refused for a deleted name in the stored one, so a venue already in that state can turn online booking off, or
  choose another service, and save. `DELETE` of a service through the HTTP API is as before.
- When the answer to adding a service or a table is lost, Settings no longer says it could not be saved: it says it could
  not confirm it, and reads the list again, so what was saved is there.
- Saving the online booking settings sends only what that person changed, over what is read when they save. The services
  bookable online change only if they tick or untick one, and "every service, also the ones added later" is saved only
  when they change the list and see every service ticked. What is typed and not saved stays while the settings are read
  again. If somebody else saves the same list between that read and the save, their change to it is lost, and a service
  they just closed can stay open online.
