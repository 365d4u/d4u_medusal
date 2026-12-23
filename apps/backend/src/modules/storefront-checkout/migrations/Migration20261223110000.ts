import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261223110000 extends Migration {
  override async up() {
    this.addSql('ALTER TABLE public.d4u_storefront_checkout_attempt ADD COLUMN IF NOT EXISTS return_token_hash text;')
    this.addSql('CREATE UNIQUE INDEX IF NOT EXISTS idx_d4u_storefront_checkout_attempt_return_token_hash ON public.d4u_storefront_checkout_attempt (return_token_hash) WHERE return_token_hash IS NOT NULL;')
  }

  override async down() {
    // Preserve outstanding return links across application rollbacks.
  }
}
