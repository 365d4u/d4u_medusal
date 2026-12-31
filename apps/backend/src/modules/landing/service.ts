import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { CliStaffUser, LandingDraftMetadata, LandingPreviewRequest, LandingRevisionConflictError } from '../../shared/contracts'
import { database } from '../payment-shared/security'

export const LANDING_DRAFT_KEY_SCOPE: 'owner' | 'team' = 'owner'
export type Draft = Omit<LandingDraftMetadata,'preview_url'> & { draft_json: LandingPreviewRequest['draft'] }
type Actor = Pick<CliStaffUser,'user_id' | 'name'>

export class LandingError extends Error {
  constructor(readonly status: number, readonly code: string, readonly details?: LandingRevisionConflictError) {
    super(code)
  }
}

function row(r: Record<string,any>): Draft {
  return {
    draft_id: r.id, site_key: r.site_key, page_key: r.page_key, draft_json: r.draft_json,
    created_by: r.created_by, created_by_name: r.created_by_name, updated_by: r.updated_by, updated_by_name: r.updated_by_name,
    revision: Number(r.revision), product_revision: Number(r.product_revision), schema_version: r.schema_version,
    expires_at: new Date(r.expires_at).toISOString(), revoked_at: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
    data_as_of: new Date(r.data_as_of).toISOString(),
    status: r.revoked_at ? 'revoked' : r.expired ? 'expired' : 'active',
  }
}
const columns = '*, expires_at <= clock_timestamp() AS expired'

export function active(draft: Draft) {
  if (draft.status !== 'active' || Date.parse(draft.expires_at) <= Date.now()) throw new LandingError(410,'DRAFT_GONE')
  return draft
}

function conflict(draft: Draft, revision?: number): never {
  const { draft_id, updated_by, updated_by_name, expires_at, revoked_at } = active(draft)
  throw new LandingError(409,'REVISION_CONFLICT',{
    code: 'REVISION_CONFLICT', draft_id, expected_revision: revision ?? null, current_revision: draft.revision,
    updated_by, updated_by_name, expires_at, revoked_at, message: 'The current draft revision is required.',
    suggestion: 'Fetch the latest draft, reconcile your changes and retry with its revision.',
  })
}

async function byId(db: Pool | PoolClient, id: string) {
  const result = await db.query(`SELECT ${columns} FROM d4u_landing_draft WHERE id=$1`,[id])
  if (!result.rows.length) throw new LandingError(404,'DRAFT_NOT_FOUND')
  return row(result.rows[0])
}

export default class LandingService {
  get db() { return database(process.env.DATABASE_URL!) }
  get keyScope(): 'owner' | 'team' { return LANDING_DRAFT_KEY_SCOPE }

  getDraftById(id: string) { return byId(this.db,id) }

  async createOrUpdateDraft(input: LandingPreviewRequest, actor: Actor) {
    const db = await this.db.connect()
    try {
      await db.query('BEGIN')
      const result = await this.save(db,input,actor)
      await db.query('COMMIT')
      return result
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    } finally { db.release() }
  }

  private async save(db: PoolClient, { draft_id, draft, revision }: LandingPreviewRequest, actor: Actor) {
    const site = draft.site_key ?? 'www'
    let current: Draft | undefined
    if (draft_id) {
      current = active(await byId(db,draft_id))
      if (site !== current.site_key || draft.key !== current.page_key) throw new LandingError(400,'DRAFT_KEY_MISMATCH')
    } else {
      const owner = this.keyScope === 'owner' ? actor.user_id : null
      // Serialize absent-key inserts and expired-key replacement within one transaction.
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify(['landing',site,owner,draft.key])])
      const { rows } = await db.query(`SELECT ${columns} FROM d4u_landing_draft
        WHERE site_key=$1 AND page_key=$2 AND ($3::text IS NULL OR created_by=$3) AND revoked_at IS NULL FOR UPDATE`,
        [site,draft.key,owner])
      if (rows.length) current = row(rows[0])
      if (current?.status === 'expired' && revision === undefined) {
        await db.query('UPDATE d4u_landing_draft SET revoked_at=now(),updated_at=now() WHERE id=$1',[current.draft_id])
        current = undefined
      }
    }
    const values = [JSON.stringify(draft),actor.user_id,actor.name || null]
    if (!current) {
      if (revision !== undefined) throw new LandingError(404,'DRAFT_NOT_FOUND')
      const { rows } = await db.query(`INSERT INTO d4u_landing_draft
        (draft_json,created_by,created_by_name,updated_by,updated_by_name,id,site_key,page_key,data_as_of,expires_at)
        VALUES ($1,$2,$3,$2,$3,$4,$5,$6,now(),now()+interval '24 hours') RETURNING ${columns}`,
        [...values,'ld_' + randomUUID(),site,draft.key])
      return row(rows[0])
    }
    active(current)
    if (revision === undefined) conflict(current)
    const { rows } = await db.query(`UPDATE d4u_landing_draft SET draft_json=$1,updated_by=$2,updated_by_name=$3,
      revision=revision+1,expires_at=GREATEST(expires_at,now()+interval '24 hours'),updated_at=now()
      WHERE id=$4 AND revision=$5 AND revoked_at IS NULL AND expires_at>now() RETURNING ${columns}`,
      [...values,current.draft_id,revision])
    if (!rows.length) conflict(await byId(db,current.draft_id),revision)
    return row(rows[0])
  }

  // CAS prevents concurrent reads of the same snapshot from bumping the counter twice.
  async refreshProductRevision(draft: Draft, changed = true, asOf = new Date()) {
    const { rows } = await this.db.query(`UPDATE d4u_landing_draft
      SET product_revision=product_revision+$1::bigint,data_as_of=GREATEST(data_as_of,$2)
      WHERE id=$3 AND revision=$4 AND product_revision=$5 AND revoked_at IS NULL AND expires_at>now()
      RETURNING ${columns}`,[changed ? 1 : 0,asOf,draft.draft_id,draft.revision,draft.product_revision])
    if (rows.length) return row(rows[0])
    const current = active(await this.getDraftById(draft.draft_id))
    if (current.revision !== draft.revision) conflict(current,draft.revision)
    return current
  }

  async revokeDraft(id: string, actor: Actor) {
    const { rows } = await this.db.query(`UPDATE d4u_landing_draft
      SET revoked_at=now(),updated_at=now(),updated_by=$2,updated_by_name=$3
      WHERE id=$1 AND revoked_at IS NULL RETURNING ${columns}`,[id,actor.user_id,actor.name || null])
    return rows.length ? row(rows[0]) : this.getDraftById(id)
  }
}

type ScopeLike = {
  resolve<T = any>(key: string, options?: { allowUnregistered?: boolean }): T | undefined
}

let defaultService: LandingService | undefined

export function landingService(scope?: ScopeLike): LandingService {
  const injected = scope?.resolve<LandingService>('landing', { allowUnregistered: true })
  if (injected) return injected
  return (defaultService ??= new LandingService())
}
