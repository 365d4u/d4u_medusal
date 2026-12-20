import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261220090000 extends Migration {
  override async up() {
    const eligible = "(pricing_mode = 'custom_quote' AND deposit_cents IS NOT NULL AND deposit_cents > 0)"
    this.addSql(`UPDATE d4u_custom_product_spec SET self_serve_deposit_enabled = ${eligible}, updated_at = now()
      WHERE deleted_at IS NULL AND self_serve_deposit_enabled IS DISTINCT FROM ${eligible}`)
  }

  override async down() {
    // The old value cannot be inferred. Preserve subsequent staff decisions.
  }
}
