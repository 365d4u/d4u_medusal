import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261226077300 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_high_custom_pin_placement (
      scope text PRIMARY KEY,
      live_version integer NOT NULL CHECK (live_version > 0),
      live_items_json jsonb NOT NULL,
      updated_by text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`)
    // A NULL manifest is a retired draft. Its revision survives publish and revoke.
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_high_custom_pin_draft (
      scope text PRIMARY KEY,
      revision integer NOT NULL CHECK (revision > 0),
      items_json jsonb,
      updated_by text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`)
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_high_custom_pin_version (
      scope text NOT NULL,
      version integer NOT NULL CHECK (version > 0),
      items_json jsonb NOT NULL,
      summary text NOT NULL,
      published_by text NOT NULL,
      published_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (scope, version)
    )`)
    // Keep compact results across intervening writes, including a later rollback.
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_high_custom_pin_receipt (
      scope text NOT NULL,
      idempotency_key text NOT NULL,
      fingerprint text NOT NULL,
      response_json jsonb NOT NULL,
      created_by text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (scope, idempotency_key)
    )`)
  }
}
