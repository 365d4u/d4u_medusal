import { Migration } from '@medusajs/framework/mikro-orm/migrations'
import { fundsSchema, fundsTables } from '../../payment-shared/schema'

const attempts = 'd4u_storefront_checkout_attempt'
const archive = 'd4u_recovery_v11_rollback'
const recovery = {
  gateway_binding:'jsonb', recovery_lease_token:'text', recovery_lease_until:'timestamptz', recovery_attempts:'integer NOT NULL DEFAULT 0',
  next_recovery_at:'timestamptz', recovery_status:"text NOT NULL DEFAULT 'pending'",
}
const columns = Object.keys(recovery)

export class Migration20261213000000 extends Migration {
  override async up() {
    for (const table of fundsTables) this.addSql(`ALTER TABLE IF EXISTS ${table}_rollback RENAME TO ${table}`)
    for (const sql of fundsSchema) this.addSql(sql)
    this.addSql(`ALTER TABLE ${attempts} ${Object.entries(recovery).map(([name,type])=>'ADD COLUMN IF NOT EXISTS '+name+' '+type).join(',')}`)
    this.addSql(`DO $$ BEGIN IF to_regclass('${archive}') IS NOT NULL THEN
      UPDATE ${attempts} a SET ${columns.map(k=>k+'=r.'+k).join(',')} FROM ${archive} r WHERE a.id=r.id;
      DROP TABLE ${archive};
    END IF; END $$`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_checkout_recovery ON ${attempts} (next_recovery_at NULLS FIRST,id)
      WHERE state='captured_order_pending' AND recovery_status='pending' AND deleted_at IS NULL AND order_id IS NULL`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_checkout_expiry ON ${attempts} (expires_at,id)
      WHERE state IN ('initiating','awaiting_provider','verifying') AND deleted_at IS NULL`)
    this.addSql(`CREATE INDEX IF NOT EXISTS idx_hold_expiry ON d4u_catalog_sale_hold (expires_at,id)
      WHERE status='held' AND deleted_at IS NULL`)
  }
  override async down() {
    // Preserve all new rows and recovery state, including soft-deleted attempts.
    for (const table of fundsTables) this.addSql(`ALTER TABLE ${table} RENAME TO ${table}_rollback`)
    this.addSql(`LOCK TABLE ${attempts} IN ACCESS EXCLUSIVE MODE`)
    this.addSql(`CREATE TABLE ${archive} AS SELECT id,${columns.join(',')} FROM ${attempts}`)
    for (const name of ['idx_checkout_recovery','idx_checkout_expiry','idx_hold_expiry']) this.addSql('DROP INDEX IF EXISTS '+name)
    this.addSql(`ALTER TABLE ${attempts} ${columns.map(k=>'DROP COLUMN '+k).join(',')}`)
  }
}
