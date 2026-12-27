- **The booking widget says when it does not know whether a booking was saved.** A guest whose
  connection drops while the booking is sent now reads, in the seven widget languages, that nobody
  knows whether it was saved, and to check their email before booking again or call the restaurant.
  Before, it said that it could not connect.
- **A booking answer cut halfway no longer leads to a second booking.** The widget took it for an
  unexpected failure and sent the next press with a new idempotency key, so a guest who pressed again
  ended with two bookings. It now keeps the key, and the second press gets the first booking.
