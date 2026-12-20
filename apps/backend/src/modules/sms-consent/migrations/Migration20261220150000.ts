import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261220150000 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_sms_consent_submission (
      id text PRIMARY KEY,
      first_name text NOT NULL,
      last_name text NOT NULL,
      phone text NOT NULL,
      phone_normalized text NOT NULL,
      email text,
      sms_consent boolean NOT NULL DEFAULT false,
      marketing_sms_consent boolean DEFAULT NULL,
      terms_accepted boolean NOT NULL,
      consent_copy_version text NOT NULL,
      consent_copy text NOT NULL,
      source_url text,
      ip_address text CONSTRAINT chk_sms_consent_ip_length CHECK (char_length(ip_address) <= 64),
      user_agent text CONSTRAINT chk_sms_consent_agent_length CHECK (char_length(user_agent) <= 512),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz
    )`)
    this.addSql('CREATE INDEX IF NOT EXISTS idx_sms_consent_phone_normalized ON d4u_sms_consent_submission (phone_normalized) WHERE deleted_at IS NULL')
    this.addSql('CREATE INDEX IF NOT EXISTS idx_sms_consent_created_at ON d4u_sms_consent_submission (created_at) WHERE deleted_at IS NULL')
    this.addSql('CREATE INDEX IF NOT EXISTS "IDX_d4u_sms_consent_submission_deleted_at" ON d4u_sms_consent_submission (deleted_at) WHERE deleted_at IS NULL')
  }

  override async down() {
    this.addSql('DROP TABLE IF EXISTS d4u_sms_consent_submission')
  }
}
