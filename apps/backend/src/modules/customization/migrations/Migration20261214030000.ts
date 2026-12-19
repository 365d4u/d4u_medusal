import { Migration } from '@medusajs/framework/mikro-orm/migrations'
import { eventSchemaV8 } from '../schema-events-v8'

export class Migration20261214030000 extends Migration {
  override async up() {
    for (const sql of eventSchemaV8) this.addSql(sql)
  }

  override async down() {
    // Keep frozen receipts, deduplication keys, suppressions and replay history across rollback.
  }
}
