import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261225071200 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_story_placement (
      placement text PRIMARY KEY,
      live_version integer NOT NULL CHECK (live_version > 0),
      live_items_json jsonb NOT NULL,
      updated_by text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`)
    // A NULL manifest is a retired draft. Its revision survives publish and revoke.
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_story_draft (
      placement text PRIMARY KEY,
      revision integer NOT NULL CHECK (revision > 0),
      items_json jsonb,
      idempotency_key text,
      updated_by text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`)
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_story_version (
      placement text NOT NULL,
      version integer NOT NULL CHECK (version > 0),
      items_json jsonb NOT NULL,
      summary text NOT NULL,
      published_by text NOT NULL,
      published_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (placement, version)
    )`)
    // Keep compact results across intervening writes, including a later rollback.
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_story_prepend_receipt (
      placement text NOT NULL,
      idempotency_key text NOT NULL,
      fingerprint text NOT NULL,
      result jsonb NOT NULL,
      PRIMARY KEY (placement, idempotency_key)
    )`)
  }

  override async down() {
    this.addSql('DROP TABLE IF EXISTS d4u_story_prepend_receipt, d4u_story_version, d4u_story_draft, d4u_story_placement')
  }
}
