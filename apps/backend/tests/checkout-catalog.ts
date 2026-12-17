import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { initializeCustomizationSchema } from '../src/modules/customization/schema-v1'
import type { Connection } from '../src/modules/customization/store'
import snapshot from '../src/modules/customization/migrations/.snapshot-customization.json'

export async function customizationCatalog(db: Connection) {
  const actualNames = await db.query("SELECT tablename FROM pg_tables WHERE schemaname=current_schema() AND (starts_with(tablename,'d4u_custom_') OR starts_with(tablename,'d4u_crm_') OR tablename='d4u_shipping_fee_bill') ORDER BY tablename")
  const tables = actualNames.rows.map(r => r.tablename)
  const rows = async (select: string) => (await db.query(`WITH tbl AS (
    SELECT oid, relname FROM pg_class WHERE relnamespace=current_schema()::regnamespace AND relname=ANY($1::text[])
  ) ${select} ORDER BY 1,2`, [tables])).rows
  const columns = await rows(`SELECT tbl.relname,a.attname,format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull,
    pg_get_expr(d.adbin,d.adrelid) AS default_value FROM tbl JOIN pg_attribute a ON a.attrelid=tbl.oid
    LEFT JOIN pg_attrdef d ON d.adrelid=tbl.oid AND d.adnum=a.attnum WHERE a.attnum>0 AND NOT a.attisdropped`)
  const constraints = await rows(`SELECT tbl.relname,c.conname,pg_get_constraintdef(c.oid,true) AS definition
    FROM tbl JOIN pg_constraint c ON c.conrelid=tbl.oid WHERE c.contype IN ('c','p','f','u')`)
  const indexes = await rows(`SELECT tbl.relname,idx.relname AS index_name,i.indisprimary,i.indisunique,
    pg_get_expr(i.indpred,i.indrelid) AS predicate,
    ARRAY(SELECT pg_get_indexdef(i.indexrelid,k,true) FROM generate_series(1,i.indnkeyatts) k ORDER BY k) AS keys
    FROM tbl JOIN pg_index i ON i.indrelid=tbl.oid JOIN pg_class idx ON idx.oid=i.indexrelid`)
  return {columns,constraints,indexes}
}

async function buildSnapshot(sql: Connection) {
  const schema = 'snapshot_' + randomUUID().replace(/-/g,'')
  await sql.query('CREATE SCHEMA ' + schema)
  await sql.query('SET LOCAL search_path TO ' + schema)
  for (const table of snapshot.tables) {
    const columns = Object.values(table.columns).map(c => `"${c.name}" ${c.type}` +
      (c.nullable ? '' : ' NOT NULL') + (c.default === null ? '' : ' DEFAULT ' + c.default))
    await sql.query(`CREATE TABLE "${table.name}" (${columns.join(',')})`)
    for (const check of table.checks) await sql.query(`ALTER TABLE "${table.name}" ADD CONSTRAINT "${check.name}" CHECK (${check.expression})`)
    for (const index of table.indexes) {
      if ('expression' in index && index.expression) await sql.query(index.expression)
      else {
        assert.ok(index.primary)
        await sql.query(`ALTER TABLE "${table.name}" ADD CONSTRAINT "${index.keyName}" PRIMARY KEY ("${index.columnNames.join('","')}")`)
      }
    }
  }
  for (const table of snapshot.tables) {
    for (const fk of Object.values(table.foreignKeys)) {
      await sql.query(`ALTER TABLE "${table.name}" ADD CONSTRAINT "${fk.constraintName}" FOREIGN KEY ("${fk.columnNames.join('","')}")
        REFERENCES "${fk.referencedTableName.split('.')[1]}" ("${fk.referencedColumnNames.join('","')}") ON UPDATE ${fk.updateRule}`
        + ('deleteRule' in fk ? ' ON DELETE ' + fk.deleteRule : ''))
    }
  }
}

export async function verifyCheckoutCatalog(sql: Connection) {
  const lite = new PGlite()
  try {
    await initializeCustomizationSchema(lite)
    const actual = await customizationCatalog(sql)
    const tables = snapshot.tables.map(t => t.name).sort()
    assert.deepEqual([...new Set(actual.columns.map(row => row.relname))], tables)
    assert.deepEqual(await customizationCatalog(lite),actual,'PGlite and migrated PostgreSQL catalogs differ')
    await sql.query('BEGIN')
    try {
      await buildSnapshot(sql)
      assert.deepEqual(await customizationCatalog(sql),actual,'Snapshot and migrated PostgreSQL catalogs differ')
    } finally { await sql.query('ROLLBACK') }
    console.log('PostgreSQL / PGlite / model snapshot match across',tables.length,'tables,',
      actual.columns.length,'columns,',actual.constraints.length,'constraints and',actual.indexes.length,'indexes.')
  } finally { await lite.close() }
}
