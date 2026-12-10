import { Migration } from '@medusajs/framework/mikro-orm/migrations'
import { accountSchemaV8 } from '../schema-v8'

const archive = 'd4u_customer_v8_rollback'
const archiveColumns = '(source text, id text, data jsonb NOT NULL, PRIMARY KEY(source,id))'
const state = 'd4u_customer_credential_state'
const mail = 'd4u_customer_auth_mail_outbox'
const sessions = 'd4u_customer_refresh_session'

export class Migration20261210210000 extends Migration {
  override async up() {
    for (const sql of accountSchemaV8) this.addSql(sql)
    this.addSql(`CREATE TABLE IF NOT EXISTS ${archive} ${archiveColumns}`)
    for (const table of [state, mail]) this.addSql(`INSERT INTO ${table}
      SELECT (jsonb_populate_record(NULL::${table},data)).* FROM ${archive} WHERE source='${table}'`)
    this.addSql(`UPDATE ${sessions} s SET device_id_hash=a.data->>'device_id_hash',
      rotation_receipt_ciphertext=CASE WHEN s.revoked_at IS NULL AND s.expires_at>now() AND (a.data->>'rotation_grace_until')::timestamptz>=now()
        THEN a.data->>'rotation_receipt_ciphertext' END,
      rotation_grace_until=CASE WHEN s.revoked_at IS NULL AND s.expires_at>now() AND (a.data->>'rotation_grace_until')::timestamptz>=now()
        THEN (a.data->>'rotation_grace_until')::timestamptz END
      FROM ${archive} a WHERE a.source='${sessions}' AND s.id=a.id`)
    this.addSql(`DROP TABLE ${archive}`)
  }
  override async down() {
    this.addSql(`LOCK TABLE ${sessions}, ${mail}, ${state} IN ACCESS EXCLUSIVE MODE`)
    this.addSql(`CREATE TABLE ${archive} ${archiveColumns}`)
    for (const [table,key] of [[state,'customer_id'],[mail,'id']]) {
      this.addSql(`INSERT INTO ${archive} SELECT '${table}', ${key}, to_jsonb(t) FROM ${table} t`)
      this.addSql(`DROP TABLE ${table}`)
    }
    this.addSql(`INSERT INTO ${archive} SELECT '${sessions}', id,jsonb_build_object('device_id_hash',device_id_hash,
      'rotation_receipt_ciphertext',rotation_receipt_ciphertext,'rotation_grace_until',rotation_grace_until)
      FROM ${sessions} WHERE device_id_hash IS NOT NULL OR rotation_grace_until IS NOT NULL OR rotation_receipt_ciphertext IS NOT NULL`)
    this.addSql(`ALTER TABLE ${sessions} DROP COLUMN device_id_hash, DROP COLUMN rotation_receipt_ciphertext, DROP COLUMN rotation_grace_until`)
  }
}
