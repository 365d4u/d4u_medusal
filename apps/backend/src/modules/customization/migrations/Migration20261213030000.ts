import { Migration } from '@medusajs/framework/mikro-orm/migrations'
import { actionSchemaV7 } from '../schema-actions-v7'

export class Migration20261213030000 extends Migration {
  override async up() {
    for (const sql of actionSchemaV7) this.addSql(sql)
  }

  override async down() {
    // Preserve audit, uncertain effects and task uniqueness across a binary rollback.
    // The additive, idempotent up migration accepts the retained tables.
  }
}
