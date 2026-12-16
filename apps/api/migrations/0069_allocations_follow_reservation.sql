-- ADR-0049: an allocation is active exactly while its reservation is booked or seated, and has its venue and window.
-- The exclusion constraint checks those copies, so a write that lets them drift is refused at COMMIT, from any writer.
-- A trigger reads only the rows a transaction touches: a row stored before this migration cannot stop the API starting.
-- search_path is the one of the migration, so a writer with another one (a data load sets it empty) is still checked.
CREATE FUNCTION "table_allocations_follow_reservation"() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
  checked text;
BEGIN
  -- Above read committed the query below reads the snapshot of this transaction, not what others committed since.
  IF current_setting('transaction_isolation') IN ('repeatable read', 'serializable') THEN
    RAISE EXCEPTION 'this write needs READ COMMITTED isolation and the transaction runs at %: above it, the check that allocations follow their reservation cannot see what other transactions committed', upper(current_setting('transaction_isolation'))
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = 'table_allocations_follow_reservation';
  END IF;
  IF TG_TABLE_NAME = 'table_allocations' THEN
    checked := NEW.reservation_id;
    -- Waits for a status or window change of this reservation that has not committed, so the query below sees it.
    PERFORM 1 FROM reservations WHERE id = checked FOR SHARE;
  ELSE
    checked := NEW.id;
  END IF;
  IF EXISTS (
    SELECT 1 FROM table_allocations a JOIN reservations r ON r.id = a.reservation_id
    WHERE a.reservation_id = checked
      AND (a.active <> (r.status IN ('booked', 'seated'))
        OR a.venue_id <> r.venue_id OR a.starts_at <> r.starts_at OR a.ends_at <> r.ends_at)
  ) THEN
    RAISE EXCEPTION 'an allocation of reservation % does not follow it: active, venue and window must match', checked
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = 'table_allocations_follow_reservation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "table_allocations_follow_reservation" AFTER INSERT OR UPDATE ON "table_allocations"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "table_allocations_follow_reservation"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "reservations_allocations_follow" AFTER UPDATE OF "status", "venue_id", "starts_at", "ends_at" ON "reservations"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "table_allocations_follow_reservation"();
