import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261223052303 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_order_payment_link (
      id text PRIMARY KEY,
      business_env text NOT NULL CHECK (btrim(business_env)<>''),
      gateway_family text NOT NULL CHECK (gateway_family IN ('ocean','paypal','offline')),
      external_tx_id text NOT NULL CHECK (btrim(external_tx_id)<>''),
      source_kind text NOT NULL CHECK (source_kind IN ('native','invoice','card','tranche','flow')),
      source_ref text NOT NULL CHECK (btrim(source_ref)<>''),
      fact_key text NOT NULL,
      entry_kind text NOT NULL,
      target_kind text NOT NULL,
      order_id text REFERENCES public.d4u_order(id) ON DELETE RESTRICT,
      shipping_fee_bill_id text REFERENCES public.d4u_shipping_fee_bill(id) ON DELETE RESTRICT,
      target_key text GENERATED ALWAYS AS
        (coalesce('order:'||order_id,'shipping_fee_bill:'||shipping_fee_bill_id,'unallocated')) STORED NOT NULL,
      delta_cents bigint NOT NULL CHECK (delta_cents<>0),
      currency_code text NOT NULL DEFAULT 'usd' CHECK (currency_code='usd'),
      occurred_at timestamptz NOT NULL,
      actor_id text, proof_ref text,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK ((target_kind='order' AND order_id IS NOT NULL AND shipping_fee_bill_id IS NULL)
        OR (target_kind='shipping_fee_bill' AND order_id IS NULL AND shipping_fee_bill_id IS NOT NULL)
        OR (target_kind='unallocated' AND order_id IS NULL AND shipping_fee_bill_id IS NULL)),
      CHECK ((entry_kind='capture' AND fact_key='cap' AND delta_cents>0)
        OR (entry_kind='refund' AND fact_key ~ '^refund:.+' AND delta_cents<0)
        OR (entry_kind='claim' AND fact_key ~ '^claim:.+' AND actor_id IS NOT NULL AND proof_ref IS NOT NULL
          AND ((target_kind='unallocated' AND delta_cents<0) OR (target_kind='order' AND delta_cents>0)))),
      UNIQUE (business_env,gateway_family,external_tx_id,fact_key,target_key)
    )`)
    this.addSql('CREATE INDEX IF NOT EXISTS idx_order_payment_target ON public.d4u_order_payment_link(order_id,occurred_at,id)')
    this.addSql('CREATE INDEX IF NOT EXISTS idx_order_payment_source ON public.d4u_order_payment_link(source_kind,source_ref)')
    this.addSql('CREATE INDEX IF NOT EXISTS idx_order_payment_fact ON public.d4u_order_payment_link(business_env,fact_key)')
  }

  override async down() {
    // Preserve allocations and their audit trail across application rollback.
  }
}
