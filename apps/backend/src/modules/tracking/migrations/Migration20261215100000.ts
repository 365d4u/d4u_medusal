import { Migration } from '@medusajs/framework/mikro-orm/migrations'
import { trackingSchema } from '../schema-v1'

export class Migration20261215100000 extends Migration {
  override async up() {
    for (const statement of trackingSchema) this.addSql(statement)
  }

  override async down() {
    this.addSql('DROP TABLE d4u_tracking_delivery_log, d4u_tracking_outbox_event, d4u_attribution_record')
  }
}
