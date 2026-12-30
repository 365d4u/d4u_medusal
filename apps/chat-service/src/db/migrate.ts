import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Pool, type PoolClient } from 'pg'
import { runMigrations } from 'graphile-worker'

export function database(url=process.env.LIVE_CHAT_DATABASE_URL || process.env.DATABASE_URL) {
  if (!url || new URL(url).pathname!=='/d4u_live_chat') throw Error('Dedicated d4u_live_chat database required')
  const pool = new Pool({connectionString:url,max:12,connectionTimeoutMillis:5000,keepAlive:true})
  pool.on('error',()=>console.error('Live Chat database disconnected'))
  pool.on('connect',client=>client.on('error',()=>console.error('Chat connection lost')))
  return pool
}

export async function transaction<T>(pool:Pool, work:(tx:PoolClient)=>Promise<T>) {
  const tx = await pool.connect()
  let discard = false
  try {
    await tx.query('BEGIN')
    const value = await work(tx)
    await tx.query('COMMIT')
    return value
  } catch (err) {
    await tx.query('ROLLBACK').catch(()=>{ discard=true })
    throw err
  } finally { tx.release(discard) }
}

export async function migrate(pool:Pool) {
  const scripts = await Promise.all(['schema.sql','rename-live-chat-channel.sql',
    'migrations/replies.sql','migrations/reactions.sql','migrations/read-receipts.sql','migrations/edit-recall.sql',
    'migrations/video-transcode.sql','migrations/medusa-outbound.sql','migrations/notice-guest.sql'].map(file=>
    readFile(join(__dirname,file),'utf8')))
  await transaction(pool,async tx=>{
    const {rows:[row]} = await tx.query('SELECT current_database() AS db')
    if (row.db!=='d4u_live_chat') throw Error('Incorrect database')
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('live-chat-migration'))")
    for (const sql of scripts) await tx.query(sql)
  })
  await runMigrations({pgPool:pool})
}

if (require.main===module) {
  const pool = database()
  migrate(pool).catch(()=>{ console.error('Chat migration failed'); process.exitCode=1 }).finally(()=>pool.end())
}
