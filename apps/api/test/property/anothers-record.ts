import { sql } from "drizzle-orm";

/**
 * The bookings on a guest record that does not hold their contact, itself or through a record merged into it: one
 * person's booking on another's record.
 */
export const ON_ANOTHERS_RECORD = sql`
  with recursive family (root, id) as (
    select id, id from guests where merged_into is null
    union all
    select f.root, g.id from family f join guests g on g.merged_into = f.id
  )
  select r.id, r.guest_contact, r.guest_id from reservations r
  where r.guest_id is not null and not exists (
    select 1 from family f join guests g on g.id = f.id where f.root = r.guest_id and r.contact_key in (g.email, g.phone)
  )`;
