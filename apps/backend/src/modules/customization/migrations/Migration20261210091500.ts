import { Migration } from '@medusajs/framework/mikro-orm/migrations'
import { fulfillmentSchemaV5, revertFulfillmentSchemaV5 } from '../schema-fulfillment-v5'

export class Migration20261210091500 extends Migration {
  override async up() {
    for (const statement of fulfillmentSchemaV5) this.addSql(statement)
  }

  override async down() {
    for (const statement of revertFulfillmentSchemaV5) this.addSql(statement)
  }
}
