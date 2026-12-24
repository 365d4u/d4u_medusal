import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261223180000 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE d4u_landing_draft (
      id text PRIMARY KEY,
      site_key text NOT NULL DEFAULT 'www',
      page_key text NOT NULL,
      created_by text NOT NULL,
      created_by_name text,
      updated_by text NOT NULL,
      updated_by_name text,
      revision bigint NOT NULL DEFAULT 1,
      product_revision bigint NOT NULL DEFAULT 1,
      schema_version integer NOT NULL DEFAULT 1,
      draft_json jsonb NOT NULL,
      data_as_of timestamptz NOT NULL,
      expires_at timestamptz NOT NULL,
      revoked_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`)
    // Before first migration only: for LANDING_DRAFT_KEY_SCOPE='team' use (site_key, page_key).
    this.addSql('CREATE UNIQUE INDEX d4u_landing_active_key ON d4u_landing_draft (site_key, created_by, page_key) WHERE revoked_at IS NULL')
    this.addSql('CREATE INDEX d4u_landing_creator ON d4u_landing_draft (created_by, updated_at DESC)')
    this.addSql('CREATE INDEX d4u_landing_key ON d4u_landing_draft (site_key, page_key)')
    this.addSql('CREATE INDEX d4u_landing_expiry ON d4u_landing_draft (expires_at) WHERE revoked_at IS NULL')
  }

  override async down() {
    this.addSql('DROP TABLE d4u_landing_draft')
  }
}
