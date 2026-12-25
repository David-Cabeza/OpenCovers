-- An erased reservation has no mail waiting or given up (ADR-0060).
-- drill: warn. An erasure by a release from before the table leaves the row, and no attempt sends it.
select o.reservation_id, o.recipient, o.state from email_outbox o join reservations r on r.id = o.reservation_id where r.erased
