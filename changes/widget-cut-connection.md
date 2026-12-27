- **The booking widget says when it does not know whether a booking was saved.** A guest whose
  booking gets no answer from the API now reads, in the seven widget languages, that nobody knows
  whether it was saved. A guest who left an email is asked to check it before booking again or to
  call the restaurant. A guest who left only a phone is asked to call before booking again. Before,
  the widget said that it could not connect or could not complete the booking.
- **A broken answer no longer leads to a second booking.** The widget dropped its idempotency key
  when the answer was cut halfway, or was a 403, 404 or 408 from a server between the guest and the
  API, so the next press booked again. It now keeps the key of a write until it reads a success or
  an error code of the API, on the booking, the waitlist and the guest's link.
