import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { database } from '../modules/payment-shared/security'

export const managementDb = () => database(process.env.DATABASE_URL!)

export async function contentRecord(key: string, client: any = managementDb()) {
  return (
    await client.query('SELECT payload FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL', [key])
  ).rows[0]?.payload
}

export async function upsertContent(client: PoolClient, key: string, payload: unknown) {
  const { rows } = await client.query<{ key: string; payload: unknown; updated_at: Date }>(
    `INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
   VALUES($1,$2,$3,now(),clock_timestamp()) ON CONFLICT(key) WHERE deleted_at IS NULL
   DO UPDATE SET payload=EXCLUDED.payload,updated_at=EXCLUDED.updated_at RETURNING key,payload,updated_at`,
    ['content_' + randomUUID(), key, JSON.stringify(payload)],
  )
  return rows[0]
}

export async function saveContent(db: PoolClient, key: string, payload: unknown, insertOnly = false) {
  const conflict = insertOnly ? 'NOTHING' : 'UPDATE SET payload=EXCLUDED.payload,updated_at=now()'
  await db.query(
    `INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
    VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO ` + conflict,
    ['content_' + randomUUID(), key, JSON.stringify(payload)],
  )
}

export async function managementAudit(client: any, actor: string, subject: string, before: any, after: any) {
  const name = (await client.query('SELECT d4u_invoice_actor_name($1) AS name', [actor])).rows[0]?.name || actor
  await client.query(
    `INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now())`,
    [
      'audit_' + randomUUID(),
      'admin-event:' + randomUUID(),
      JSON.stringify({ actor, actor_name: name, subject, before, after, at: new Date().toISOString() }),
    ],
  )
}
