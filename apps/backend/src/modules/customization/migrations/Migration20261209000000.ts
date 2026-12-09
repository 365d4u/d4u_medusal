import { Migration } from '@medusajs/framework/mikro-orm/migrations'
import { schemaV1 } from '../schema-v1'

export class Migration20261209000000 extends Migration {
  override async up() {
    for (const statement of schemaV1) this.addSql(statement)
  }

  override async down() {
    this.addSql('DROP TABLE d4u_custom_stage_override, d4u_custom_quote_revision, d4u_custom_artifact, d4u_custom_payment_tranche, d4u_custom_payment_card, d4u_custom_order, d4u_custom_threshold_policy')
  }
}
