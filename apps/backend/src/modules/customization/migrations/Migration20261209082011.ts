import { Migration } from '@medusajs/framework/mikro-orm/migrations'
import { paymentSchemaV3 } from '../schema-payments-v3'

export class Migration20261209082011 extends Migration {
  override async up() {
    for (const statement of paymentSchemaV3) this.addSql(statement)
  }

  override async down() {
    this.addSql('DROP TABLE d4u_custom_refund, d4u_custom_payment_intent, d4u_custom_outbox_event')
  }
}
