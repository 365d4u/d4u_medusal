import { Migration } from '@medusajs/framework/mikro-orm/migrations'
import { checkoutSchemaV6, restoreCheckoutDataV6, revertCheckoutSchemaV6 } from '../schema-checkout-v6'

export class Migration20261210153000 extends Migration {
  override async up() {
    for (const statement of [...checkoutSchemaV6, ...restoreCheckoutDataV6]) this.addSql(statement)
  }

  override async down() {
    for (const statement of revertCheckoutSchemaV6) this.addSql(statement)
  }
}
