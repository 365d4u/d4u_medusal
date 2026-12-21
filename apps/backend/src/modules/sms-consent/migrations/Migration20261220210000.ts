import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261220210000 extends Migration {
  override async up() {
    this.addSql(
      'ALTER TABLE IF EXISTS "d4u_sms_consent_submission" ALTER COLUMN "phone" DROP NOT NULL, ALTER COLUMN "phone_normalized" DROP NOT NULL;'
    )
  }

  override async down() {
    // Non-destructive rollback: keep phone columns nullable so email-only consent submissions are never lost.
  }
}
