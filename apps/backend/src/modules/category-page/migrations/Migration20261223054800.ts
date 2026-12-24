import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261223054800 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_category_page_draft (
        id text PRIMARY KEY,
        site_key text NOT NULL DEFAULT 'www',
        category_id text NOT NULL,
        category_handle text NOT NULL,
        base_release_id text,
        schema_version integer NOT NULL DEFAULT 1,
        revision bigint NOT NULL DEFAULT 1,
        product_revision bigint NOT NULL DEFAULT 1,
        draft_json jsonb NOT NULL,
        entity_patch_json jsonb,
        summary text,
        created_by text NOT NULL,
        created_by_name text,
        updated_by text NOT NULL,
        updated_by_name text,
        data_as_of timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        revoked_at timestamptz,
        published_release_id text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`)
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS d4u_cat_draft_active_owner
        ON d4u_category_page_draft (site_key, category_id, created_by)
        WHERE revoked_at IS NULL AND published_release_id IS NULL`)
    this.addSql(`CREATE INDEX IF NOT EXISTS d4u_cat_draft_category ON d4u_category_page_draft (site_key, category_id, updated_at DESC)`)
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_category_page_release (
        id text PRIMARY KEY,
        site_key text NOT NULL DEFAULT 'www',
        category_id text NOT NULL,
        version integer NOT NULL,
        schema_version integer NOT NULL DEFAULT 1,
        config_json jsonb NOT NULL,
        entity_snapshot_json jsonb NOT NULL,
        source_draft_id text,
        rollback_from_version integer,
        change_summary text,
        config_sha256 text NOT NULL,
        published_by text NOT NULL,
        published_by_name text,
        published_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (site_key, category_id, version)
      )`)
    this.addSql(`CREATE INDEX IF NOT EXISTS d4u_cat_release_lookup ON d4u_category_page_release (site_key, category_id, version DESC)`)
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_category_page_pointer (
        site_key text NOT NULL DEFAULT 'www',
        category_id text NOT NULL,
        active_release_id text REFERENCES d4u_category_page_release(id),
        active_version integer,
        updated_by text NOT NULL,
        updated_by_name text,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (site_key, category_id)
      )`)
  }

  // Preserve operator drafts and release history on application rollback.
  override async down() {}
}
