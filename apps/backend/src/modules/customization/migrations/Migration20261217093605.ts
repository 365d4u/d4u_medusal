import { Migration } from '@medusajs/framework/mikro-orm/migrations'
import { shippingBillSchema } from '../schema-shipping-v9'

export class Migration20261217093605 extends Migration {
  override async up() {
    for (const sql of shippingBillSchema) this.addSql(sql)
  }

  override async down() {
    // Keep financial and fulfillment audit history across application rollbacks.
  }
}
