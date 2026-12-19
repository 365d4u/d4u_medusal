import { Migration } from "@medusajs/framework/mikro-orm/migrations";

const tables = ['d4u_storefront_checkout_attempt','d4u_catalog_sale_hold']
const archive = 'd4u_storefront_v9_rollback'

export class Migration20261210230000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "d4u_storefront_checkout_attempt" ("id" text not null, "attempt_ref" text not null, "capability_hash" text not null, "idempotency_key" text not null, "fingerprint_hash" text not null, "idempotency_aliases" jsonb not null default '[]', "cart_id" text not null, "cart_revision" text not null, "customer_id" text null, "provider_id" text not null, "return_profile" text not null, "payment_collection_id" text null, "payment_session_id" text null, "amount_major" text not null, "currency_code" text not null, "state" text not null, "order_id" text null, "failure_code" text null, "action_ciphertext" text null, "expires_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "d4u_storefront_checkout_attempt_pkey" primary key ("id"));`);
    this.addSql(`create index if not exists "idx_checkout_attempt_payment_session_id" on "d4u_storefront_checkout_attempt" ("payment_session_id");`);
    this.addSql(`create index if not exists "idx_checkout_attempt_cart_id_state" on "d4u_storefront_checkout_attempt" ("cart_id", "state");`);
    this.addSql(`alter table if exists "d4u_storefront_checkout_attempt" add constraint "uq_checkout_attempt_cart_id_idempotency_key" unique ("cart_id", "idempotency_key");`);
    this.addSql(`alter table if exists "d4u_storefront_checkout_attempt" add constraint "uq_checkout_attempt_attempt_ref" unique ("attempt_ref");`);

    this.addSql(`create table if not exists "d4u_catalog_sale_hold" ("id" text not null, "product_id" text not null, "variant_id" text not null, "sale_version" text not null, "cart_id" text not null, "attempt_id" text not null, "quantity" integer not null, "status" text not null, "expires_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "d4u_catalog_sale_hold_pkey" primary key ("id"), constraint chk_sale_hold_status check (status IN ('held','converted','released','expired')));`);
    this.addSql(`create index if not exists "idx_sale_hold_product_id_status_expires_at" on "d4u_catalog_sale_hold" ("product_id", "status", "expires_at");`);
    this.addSql(`alter table if exists "d4u_catalog_sale_hold" add constraint "uq_sale_hold_attempt_id_variant_id" unique ("attempt_id", "variant_id");`);
    this.addSql(`CREATE TABLE IF NOT EXISTS ${archive} (source text, id text, payload jsonb NOT NULL, PRIMARY KEY(source,id))`)
    for (const table of tables) this.addSql(`INSERT INTO ${table}
      SELECT (jsonb_populate_record(NULL::${table},payload)).* FROM ${archive} WHERE source='${table}'`)
    this.addSql(`DROP TABLE ${archive}`)
  }

  override async down(): Promise<void> {
    this.addSql(`LOCK TABLE ${tables.join(',')} IN ACCESS EXCLUSIVE MODE`)
    this.addSql(`CREATE TABLE ${archive} (source text, id text, payload jsonb NOT NULL, PRIMARY KEY(source,id))`)
    for (const table of tables) {
      this.addSql(`INSERT INTO ${archive} SELECT '${table}',id,to_jsonb(t) FROM ${table} t`)
      this.addSql(`DROP TABLE ${table}`)
    }
  }
}
