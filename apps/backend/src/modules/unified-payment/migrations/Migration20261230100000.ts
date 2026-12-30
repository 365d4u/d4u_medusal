import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261230100000 extends Migration {
  override async up() {
    this.addSql(`ALTER TABLE d4u_payment_intent ADD COLUMN IF NOT EXISTS gateway_order_no text`)
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS uq_upi_gateway_order_no
      ON d4u_payment_intent (business_env, gateway_order_no)
      WHERE gateway_order_no IS NOT NULL`)
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_payment_target_ref (
      business_env text NOT NULL,
      target_type text NOT NULL,
      target_id text NOT NULL,
      base_order_no text NOT NULL,
      next_seq integer NOT NULL DEFAULT 1 CHECK (next_seq >= 1),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (business_env, target_type, target_id),
      UNIQUE (business_env, base_order_no)
    )`)
    this.addSql(`CREATE SEQUENCE IF NOT EXISTS d4u_payment_fallback_order_no_seq START WITH 210000 INCREMENT BY 1`)
  }

  override async down() {
    // Keep gateway_order_no and d4u_payment_target_ref non-destructively so
    // in-flight external order references and reconciliation history stay intact.
    this.addSql(`SELECT 1`)
  }
}
