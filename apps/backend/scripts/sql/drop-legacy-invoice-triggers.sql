-- =============================================================================
-- Step 3E Operational Template: Drop Legacy 10-Table Medusa Invoice Triggers
-- =============================================================================
-- LOCATION NOTICE:
--   Intentionally stored under `apps/backend/scripts/sql/` (NOT `src/db/migrations/`).
--   DO NOT auto-execute during CI or container startup.
--
-- MANDATORY PRECONDITIONS (ALL MUST HOLD BEFORE RUNNING IN PRODUCTION):
--   1. Both blue-green backend slots on `165` are running >= Step 3E with
--      `LEGACY_INVOICE_TRIGGERS_REQUIRED=false` (default).
--   2. All invoice creation channels (`admin`, `cli`, `crm`, `woo_mobile`, `store_staff`)
--      have been cut over to `d4u_invoice` (`D4U_INVOICE_WRITE_MODE=all`) and observed
--      cleanly through the full observation window (7 days).
--   3. `LEGACY_INVOICE_INSTALLMENT_RECOVERY_ENABLED=false` has been set once 48h have
--      elapsed with zero active legacy `payment_session` installment attempts.
--   4. Read-only preflight `node apps/backend/scripts/check-step3e-trigger-drop-readiness.mjs`
--      returns `"ready": true` immediately before execution.
--
-- PERMANENTLY PRESERVED OBJECTS (NEVER DROPPED BY THIS SCRIPT):
--   - `public.d4u_invoice_audit` table and all historical audit rows
--   - `d4u_invoice_audit_event_key`, `d4u_invoice_audit_lookup`, `d4u_invoice_audit_time`
--   - `d4u_invoice_actor_name(text)` and `d4u_set_invoice_actor_name()` functions
--   - `d4u_invoice_actor_name` BEFORE INSERT trigger on `public.d4u_invoice_audit`
--   - `d4u_invoice_change` trigger on `public.d4u_content_record` (preserves legacy
--     `ocean-receipt:*` audit timestamps for historical OceanPayment receipts)
--   - `d4u_invoice_snapshot(text, jsonb)` and `d4u_record_invoice_change()` functions
--
-- ROLLBACK / RESTORE PROCEDURE:
--   Re-run `scripts/sql/invoice-audit.sql` (idempotent `DROP TRIGGER IF EXISTS` +
--   `CREATE TRIGGER`) to immediately restore all 10 Medusa native table triggers.
-- =============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'order',
    'order_address',
    'order_line_item',
    'order_item',
    'order_change',
    'payment_session',
    'payment',
    'capture',
    'refund',
    'payment_collection'
  ] LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS d4u_invoice_change ON public.%I', t);
    END IF;
  END LOOP;
END $$;

COMMIT;
