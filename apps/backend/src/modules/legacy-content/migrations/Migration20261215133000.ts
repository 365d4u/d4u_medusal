import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261215133000 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS "d4u_product_favorite_stat" (
      product_id text PRIMARY KEY,
      historical_offset integer NOT NULL DEFAULT 0 CHECK (historical_offset >= 0),
      wishlist_count integer NOT NULL DEFAULT 0 CHECK (wishlist_count >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`)
  }

  override async down() {
    // The original import gap cannot be reconstructed from later wishlist membership.
  }
}
