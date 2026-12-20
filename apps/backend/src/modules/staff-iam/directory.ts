import { createHash } from 'node:crypto'
import { z } from '@medusajs/framework/zod'
import type { Connection, Row } from '../customization/store'
import type { IamConfig } from './config'
import { ancestors, lineage, readDirectory, syncStatus } from './access'
import { audit, invalidatePeople, lockDirectory, safeAvatarUrl, scoped, scopeValues, transaction } from './store'

const id = z.string().min(1).max(512).refine(s => s.trim() === s && !/[\x00-\x1f]/.test(s))
const count = z.number().int().nonnegative()
const name = z.string().refine(value => !value.includes('\x00'))
const schema = z.object({
  directoryFresh:z.boolean(), snapshotAt:z.string().datetime(), upstreamProvider:z.literal('feishu'), upstreamAppId:id,
  departments:z.array(z.object({ id, name, parentId:id.nullable(), archived:z.literal(false),
    directMemberCount:count, totalMemberCount:count }).strict()),
  people:z.array(z.object({ openId:id, name, avatarUrl:z.string().refine(s => !!safeAvatarUrl(s)).nullable(),
    employmentStatus:z.literal('active'), eligible:z.literal(true), membershipsKnown:z.boolean(),
    departmentIds:z.array(id), ancestorDepartmentIds:z.array(id) }).strict()),
  departedOpenIds:z.array(id),
}).strict()
type Snapshot = z.infer<typeof schema>
class SyncFailure extends Error {
  constructor(code: string, readonly retrySeconds = 0) { super(code) }
}

export function parseSnapshot(raw: unknown, config: IamConfig, previous?: string | Date | null) {
  const parsed = schema.safeParse(raw)
  if (!parsed.success || parsed.data.upstreamAppId !== config.appId) throw new SyncFailure('invalid_snapshot')
  const snapshot = parsed.data
  const at = Date.parse(snapshot.snapshotAt)
  if (!Number.isFinite(at) || at > Date.now()+60000 || (previous && at < +new Date(previous)))
    throw new SyncFailure('invalid_snapshot_time')
  const departments = new Map(snapshot.departments.map(d => [d.id,d]))
  const people = [...snapshot.people.map(p => p.openId),...snapshot.departedOpenIds]
  if (departments.size !== snapshot.departments.length || new Set(people).size !== people.length)
    throw new SyncFailure('duplicate_identity')
  const direct = new Map<string,number>(), total = new Map<string,number>()
  for (const p of snapshot.people) {
    const ids = p.departmentIds
    const parents = ancestors(ids,departments)
    const reported = new Set(p.ancestorDepartmentIds)
    if ((!p.membershipsKnown && ids.length) || new Set(ids).size !== ids.length ||
      ids.some(key => !departments.has(key)) || reported.size !== p.ancestorDepartmentIds.length ||
      reported.size !== parents.length || parents.some(key => !reported.has(key)))
      throw new SyncFailure('invalid_membership')
    for (const key of ids) direct.set(key,(direct.get(key) ?? 0)+1)
    for (const key of [...ids,...parents]) total.set(key,(total.get(key) ?? 0)+1)
  }
  for (const d of departments.values()) {
    if ((d.parentId !== null && !departments.has(d.parentId)) ||
      d.directMemberCount !== (direct.get(d.id) ?? 0) || d.totalMemberCount !== (total.get(d.id) ?? 0))
      throw new SyncFailure('invalid_department')
  }
  return snapshot
}

async function replaceTrusted(db: Connection, config: IamConfig, snapshot: Snapshot) {
  const args = scopeValues(config)
  await db.query(`DELETE FROM d4u_staff_directory_membership WHERE ${scoped}`,args)
  await db.query(`DELETE FROM d4u_staff_directory_department WHERE ${scoped}`,args)
  await db.query(`INSERT INTO d4u_staff_directory_department
    SELECT $1,$2,id,name,"parentId","directMemberCount","totalMemberCount"
    FROM jsonb_to_recordset($3) AS d(id text,name text,"parentId" text,"directMemberCount" int,"totalMemberCount" int)`,
    [...args,JSON.stringify(snapshot.departments)])
  // Missing rows are unlisted, never tombstones. Only an explicit fresh active row clears a denial.
  await db.query(`UPDATE d4u_staff_directory_employee SET listed=false,memberships_known=false
    WHERE ${scoped} AND listed`,args)
  const people = JSON.stringify(snapshot.people)
  await db.query(`INSERT INTO d4u_staff_directory_employee
    (upstream_provider,upstream_app_id,open_id,name,avatar_url,memberships_known,listed)
    SELECT $1,$2,"openId",name,"avatarUrl","membershipsKnown",true FROM jsonb_to_recordset($3)
      AS p("openId" text,name text,"avatarUrl" text,"membershipsKnown" boolean)
    ON CONFLICT(upstream_provider,upstream_app_id,open_id) DO UPDATE SET name=excluded.name,
      avatar_url=excluded.avatar_url,memberships_known=excluded.memberships_known,listed=true,departed=false`,[...args,people])
  await db.query(`INSERT INTO d4u_staff_directory_membership
    SELECT $1,$2,"openId",jsonb_array_elements_text("departmentIds")
    FROM jsonb_to_recordset($3) AS p("openId" text,"departmentIds" jsonb)`,[...args,people])
}

async function persist(db: Connection, config: IamConfig, snapshot: Snapshot, state: Row, hash: string) {
  const args = scopeValues(config)
  const previous = await readDirectory(db,config)
  if (snapshot.directoryFresh) await replaceTrusted(db,config,snapshot)
  else {
    // Stale data may narrow known membership but may never add it back.
    const unknown = snapshot.people.filter(p => !p.membershipsKnown).map(p => p.openId)
    await db.query(`UPDATE d4u_staff_directory_employee SET memberships_known=false
      WHERE ${scoped} AND open_id=ANY($3::text[])`,[...args,unknown])
    await db.query(`DELETE FROM d4u_staff_directory_membership WHERE ${scoped} AND open_id=ANY($3::text[])`,
      [...args,[...unknown,...snapshot.departedOpenIds]])
  }
  const departed = await db.query(`INSERT INTO d4u_staff_directory_employee AS e
    (upstream_provider,upstream_app_id,open_id,departed)
    SELECT $1,$2,unnest($3::text[]),true
    ON CONFLICT(upstream_provider,upstream_app_id,open_id) DO UPDATE
      SET listed=false,memberships_known=false,departed=true WHERE NOT e.departed RETURNING open_id`,
    [...args,snapshot.departedOpenIds])
  const denied = new Set<string>(departed.rows.map(r => r.open_id))
  const revoked = await invalidatePeople(db,config,[...denied],'departed')
  const parents = new Map(snapshot.departments.map(d => [d.id,d]))
  const updated = new Map(snapshot.people.map(p => [p.openId,p]))
  const changed: string[] = []
  for (const p of previous.people.values()) {
    if (denied.has(p.openId)) continue
    const next = updated.get(p.openId)
    if (state.directory_fresh !== snapshot.directoryFresh || (p.membershipsKnown && next?.membershipsKnown === false) ||
      (snapshot.directoryFresh && (
      (p.status === 'active') !== !!next || p.membershipsKnown !== !!next?.membershipsKnown ||
      JSON.stringify([...p.departmentIds].sort()) !== JSON.stringify([...(next?.departmentIds ?? [])].sort()) ||
      p.departmentIds.some(id => JSON.stringify(lineage(id,previous.departments)) !== JSON.stringify(lineage(id,parents))))))
      changed.push(p.openId)
  }
  await invalidatePeople(db,config,changed)
  await db.query(`UPDATE d4u_staff_directory_state SET content_hash=$3,directory_fresh=$4,
    revision=gen_random_uuid() WHERE ${scoped}`,[...args,hash,snapshot.directoryFresh])
  await audit(db,config,null,'directory.changed',null,{ departed:denied.size, revoked, changed:changed.length })
}

const jitter = () => 1 + Math.floor(Math.random()*30)
async function fetchDirectory(config: IamConfig) {
  if (!config.origin.startsWith('https://')) throw new SyncFailure('https_required',3600)
  const response = await fetch(config.origin+'/api/application-management/v1/directory/snapshot',{
    method:'GET', redirect:'error', credentials:'omit', signal:AbortSignal.timeout(15000),
    headers:{ Accept:'application/json', Authorization:'Basic '+Buffer.from(config.clientId+':'+config.clientSecret).toString('base64') },
  })
  if (response.status !== 200 || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel().catch(() => {})
    const retry = response.headers.get('retry-after') ?? ''
    const seconds = /^\d+$/.test(retry) ? Number(retry) : Math.ceil((Date.parse(retry)-Date.now())/1000)
    throw new SyncFailure('http_'+response.status, response.status === 429 ? Math.max(60,seconds || 0)
      : [401,403].includes(response.status) ? 3600 : 0)
  }
  return response.json()
}

export async function syncDirectory(config: IamConfig, actor?: string) {
  return transaction(async db => {
    const args = scopeValues(config)
    // Separate lock from the policy row. Login and edits never wait for the network.
    const { rows:[lock] } = await db.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS ok',
      [JSON.stringify(['staff-directory',...args])])
    if (!lock.ok) return { status:429 as const, retryAfter:60 }
    const { rows:[prior] } = await db.query(`SELECT * FROM d4u_staff_directory_state WHERE ${scoped}`,args)
    const due = actor ? prior?.manual_sync_after : prior?.next_sync_at
    if (due && +new Date(due) > Date.now())
      return { status:429 as const, retryAfter:Math.ceil((+new Date(due)-Date.now())/1000) }
    let snapshot: Snapshot, hash: string
    try {
      snapshot = parseSnapshot(await fetchDirectory(config),config,prior?.snapshot_at)
      const { snapshotAt,...content } = snapshot
      hash = createHash('sha256').update(JSON.stringify(content)).digest('hex')
      if (prior?.snapshot_at && +new Date(prior.snapshot_at) === Date.parse(snapshotAt) && hash !== prior.content_hash)
        throw new SyncFailure('ambiguous_snapshot_time')
    } catch (error) {
      const failure = error instanceof SyncFailure ? error : new SyncFailure('unavailable')
      const retry = Math.max(failure.retrySeconds,Math.min(3600,60 * 2 ** Math.min(prior?.failures ?? 0,6))) + jitter()
      await lockDirectory(db,config)
      await db.query(`UPDATE d4u_staff_directory_state SET last_error=$3,failures=failures+1,
        next_sync_at=clock_timestamp()+$4*interval '1 second',manual_sync_after=clock_timestamp()+$4*interval '1 second'
        WHERE ${scoped}`,[...args,failure.message,retry])
      console.warn('Staff directory sync failed',{ status:failure.message, failures:(prior?.failures ?? 0)+1 })
      return { status:503 as const, retryAfter:retry }
    }
    await lockDirectory(db,config)
    const changed = hash !== prior?.content_hash
    if (changed) await persist(db,config,snapshot,prior ?? {},hash)
    // Keep the high-water timestamp even on identical responses to reject delayed older snapshots.
    const { rows:[state] } = await db.query(`UPDATE d4u_staff_directory_state SET snapshot_at=$3,
      last_synced_at=clock_timestamp(),last_trusted_at=CASE WHEN directory_fresh THEN clock_timestamp() ELSE last_trusted_at END,
      next_sync_at=clock_timestamp()+$4*interval '1 second',manual_sync_after=clock_timestamp()+interval '60 seconds',
      last_error=NULL,failures=0 WHERE ${scoped} RETURNING *`,[...args,snapshot.snapshotAt,config.intervalSeconds+jitter()])
    if (actor) await audit(db,config,actor,'directory.sync',null,{changed})
    const sync = syncStatus(state,config)
    return { status:200 as const, result:{ sync,changed,
      revision:state.revision+(sync.departmentAccessEnabled ? '.fresh' : '.stale') } }
  })
}
