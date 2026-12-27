import { Migration } from '@medusajs/framework/mikro-orm/migrations'
import { trackingChannelSchema } from '../schema-v2'

export class Migration20261227090000 extends Migration {
  // PostgreSQL requires each concurrent index build to run outside a transaction.
  override isTransactional() { return false }
  override async up() {
    for (const statement of trackingChannelSchema) this.addSql(statement)
  }

  override async down() { /* Keep credentials and attribution intact across code rollbacks. */ }
}
