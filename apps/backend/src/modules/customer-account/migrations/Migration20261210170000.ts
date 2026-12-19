import { Migration } from '@medusajs/framework/mikro-orm/migrations'
import { accountSchemaV7 } from '../schema-v7'

const tables = ['d4u_customer_auth_otp', 'd4u_customer_refresh_session', 'd4u_customer_auth_identity']
const archive = 'd4u_customer_v7_rollback'
const columns = '(source text, id text, data jsonb NOT NULL, PRIMARY KEY(source,id))'
export class Migration20261210170000 extends Migration {
  override async up() {
    for (const sql of accountSchemaV7) this.addSql(sql)
    this.addSql(`CREATE TABLE IF NOT EXISTS ${archive} ${columns}`)
    for (const table of tables) this.addSql(`INSERT INTO ${table}
      SELECT (jsonb_populate_record(NULL::${table}, data)).* FROM ${archive} WHERE source='${table}'`)
    this.addSql(`DROP TABLE ${archive}`)
  }

  override async down() {
    this.addSql(`LOCK TABLE ${tables.join(', ')} IN ACCESS EXCLUSIVE MODE`)
    this.addSql(`CREATE TABLE ${archive} ${columns}`)
    for (const table of tables) {
      this.addSql(`INSERT INTO ${archive} SELECT '${table}', id, to_jsonb(t) FROM ${table} t`)
      this.addSql(`DROP TABLE ${table}`)
    }
  }
}
