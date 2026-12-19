import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261214210000 extends Migration {
  async up() {
    // Existing sessions acquire the issued lifetime on their next rotation.
    this.addSql(`ALTER TABLE d4u_staff_iam_session ADD COLUMN IF NOT EXISTS access_token_lifetime_ms bigint`)
  }

  async down() {
    // Older workers ignore this nullable column. Preserve it across rollbacks.
  }
}
