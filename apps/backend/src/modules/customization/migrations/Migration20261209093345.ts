import { Migration } from '@medusajs/framework/mikro-orm/migrations'
import { paymentSchemaV4, revertPaymentSchemaV4 } from '../schema-payments-v4'

export class Migration20261209093345 extends Migration {
  override async up() {
    for (const statement of paymentSchemaV4) this.addSql(statement)
  }

  override async down() {
    for (const statement of revertPaymentSchemaV4) this.addSql(statement)
  }
}
