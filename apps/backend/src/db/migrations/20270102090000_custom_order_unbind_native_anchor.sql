-- Step 3D: Unbind d4u_custom_order from native Medusa "order" anchor
-- Strictly additive & idempotent: zero DROP, zero ALTER COLUMN TYPE, zero touch on legacy Medusa tables or d4u_invoice_audit.

SET LOCAL lock_timeout = '5s';

CREATE SEQUENCE IF NOT EXISTS public.order_display_id_seq START WITH 210000 INCREMENT BY 1;

ALTER TABLE IF EXISTS public.d4u_custom_order
  ADD COLUMN IF NOT EXISTS display_id bigint CHECK (display_id IS NULL OR display_id > 0),
  ADD COLUMN IF NOT EXISTS shipping_address_json jsonb,
  ADD COLUMN IF NOT EXISTS shipping_address_updated_at timestamptz;

DO $$
BEGIN
  IF to_regclass('public.d4u_custom_order') IS NOT NULL THEN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_d4u_custom_order_display_id
      ON public.d4u_custom_order (display_id)
      WHERE display_id IS NOT NULL AND deleted_at IS NULL;
  END IF;
END
$$;
