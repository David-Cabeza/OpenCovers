-- Erasure leaves no guest data on the reservation.
select id, guest_name <> '' as name, guest_contact <> '' as contact, commentary <> '' as note, dietary is not null as dietary, guest_id is not null as guest from reservations where erased and (guest_name <> '' or guest_contact <> '' or commentary <> '' or dietary is not null or guest_id is not null)
