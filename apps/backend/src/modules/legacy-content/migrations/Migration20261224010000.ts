import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261224010000 extends Migration {
  override async up() {
    this.addSql(`ALTER TABLE d4u_product_favorite_stat
      ADD COLUMN IF NOT EXISTS guest_count integer NOT NULL DEFAULT 0 CHECK (guest_count >= 0)`)
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_guest_favorite_session (
      id text PRIMARY KEY,
      token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      revoked_at timestamptz,
      merged_customer_id text,
      merged_at timestamptz
    )`)
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_guest_favorite_item (
      session_id text NOT NULL REFERENCES d4u_guest_favorite_session(id),
      product_id text NOT NULL REFERENCES d4u_product_favorite_stat(product_id),
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (session_id, product_id)
    )`)
  }

  override async down() {
    // Keep memberships, counter contributions and revocation history on rollback.
  }
}
