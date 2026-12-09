import { Migration } from '@medusajs/framework/mikro-orm/migrations'
import { migrateUniqueIndexes } from '../schema-indexes-v2'

export class Migration20261209000001 extends Migration {
  override async up() {
    for (const statement of migrateUniqueIndexes('up')) this.addSql(statement)
  }

  override async down() {
    for (const statement of migrateUniqueIndexes('down')) this.addSql(statement)
  }
}
