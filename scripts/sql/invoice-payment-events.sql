BEGIN;

CREATE OR REPLACE FUNCTION d4u_notify_invoice_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- PostgreSQL delivers NOTIFY once the change is committed.
  PERFORM pg_notify('d4u_invoice_payment', NEW.id);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS d4u_invoice_payment_event ON payment_collection;
CREATE TRIGGER d4u_invoice_payment_event
  AFTER UPDATE OF captured_amount, refunded_amount ON payment_collection
  FOR EACH ROW WHEN (OLD.captured_amount IS DISTINCT FROM NEW.captured_amount OR OLD.refunded_amount IS DISTINCT FROM NEW.refunded_amount)
  EXECUTE FUNCTION d4u_notify_invoice_payment();

CREATE OR REPLACE FUNCTION d4u_notify_invoice_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE collection_id text;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.payload IS NOT DISTINCT FROM NEW.payload THEN
    RETURN NULL;
  END IF;
  IF NEW.key LIKE 'ocean-receipt:%' AND NEW.payload->>'payment_status' = '0'
    OR NEW.key LIKE 'paypal-receipt:%' AND NEW.payload->>'status' IN ('failed', 'pending') THEN
    SELECT payment_collection_id INTO collection_id FROM payment_session
      WHERE id = split_part(NEW.key, ':', 2) AND deleted_at IS NULL AND data ? 'invoice_number';
    IF collection_id IS NOT NULL THEN
      PERFORM pg_notify('d4u_invoice_payment', collection_id);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS d4u_invoice_attempt_event ON d4u_content_record;
CREATE TRIGGER d4u_invoice_attempt_event
  AFTER INSERT OR UPDATE OF payload ON d4u_content_record
  FOR EACH ROW WHEN (NEW.key LIKE 'ocean-receipt:%' OR NEW.key LIKE 'paypal-receipt:%')
  EXECUTE FUNCTION d4u_notify_invoice_attempt();

COMMIT;
