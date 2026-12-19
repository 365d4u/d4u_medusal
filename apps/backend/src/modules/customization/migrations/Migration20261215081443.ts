import { Migration } from '@medusajs/framework/mikro-orm/migrations'
import { productSpecSchema } from '../schema-product-spec'

export class Migration20261215081443 extends Migration {
  override async up() {
    for (const sql of productSpecSchema) this.addSql(sql)
  }

  override async down() {
    // Preserve staff estimates and migrated deposits across application rollbacks.
  }
}
