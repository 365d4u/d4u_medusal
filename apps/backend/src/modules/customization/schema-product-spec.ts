export const productSpecSchema = [
  `CREATE TABLE IF NOT EXISTS "d4u_custom_product_spec" (
    "id" text PRIMARY KEY,
    "product_id" text NOT NULL,
    "pricing_mode" text NOT NULL DEFAULT 'custom_quote',
    "currency_code" text NOT NULL DEFAULT 'usd',
    "deposit_cents" integer NULL,
    "estimated_total_min_cents" integer NULL,
    "estimated_total_max_cents" integer NULL,
    "estimated_price_note" text NULL,
    "self_serve_deposit_enabled" boolean NOT NULL DEFAULT false,
    "updated_by" text NULL,
    "metadata" jsonb NULL,
    "created_at" timestamptz NOT NULL DEFAULT now(),
    "updated_at" timestamptz NOT NULL DEFAULT now(),
    "deleted_at" timestamptz NULL
  )`,
  `CREATE INDEX IF NOT EXISTS "IDX_d4u_custom_product_spec_deleted_at" ON "d4u_custom_product_spec" ("deleted_at") WHERE deleted_at IS NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_d4u_custom_product_spec_product_id" ON "d4u_custom_product_spec" ("product_id") WHERE deleted_at IS NULL`,
]
