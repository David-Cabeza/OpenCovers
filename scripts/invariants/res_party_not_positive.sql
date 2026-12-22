-- A party has at least one guest.
-- drill: warn. Rows stored before ADR-0048 may break it: constraint reservations_party_size stays NOT VALID over them and new writes are refused.
select id, party_size, status from reservations where party_size < 1
