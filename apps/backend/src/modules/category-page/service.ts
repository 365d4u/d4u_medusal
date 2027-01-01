import { randomUUID } from 'node:crypto'
import { runPgTransaction } from '../../db/pg-reader'
import { sharedPool } from '../../db/pool'
import { z } from 'zod'
import { CategoryEntityPatchSchema, CategoryPageConfigV1, defaultCategoryPage, safePlainText,
  type CategoryEntityPatch } from '../../shared/contracts/category-page'
import type { CliStaffUser } from '../../shared/contracts'
import { sha256 } from '../payment-shared/security'

type Actor = Pick<CliStaffUser,'user_id'|'name'>
export interface Entity {
  id: string
  name: string
  handle: string
  description: string | null
  is_active: boolean
  parent_category_id: string | null
}
export interface Draft {
  draft_id: string
  category_id: string
  category_handle: string
  revision: number
  draft_json: CategoryPageConfigV1
  entity_patch_json: CategoryEntityPatch | null
  expires_at: string
  created_by: string
  updated_by: string
  summary: string | null
}

export class CategoryError extends Error {
  constructor(readonly status: number, readonly code: string, readonly details: object = {}) { super(code) }
}

export const draftId = z.string().regex(/^cpd_[\w-]{1,80}$/)
const positive = z.number().int().positive()
const summary = safePlainText(300).optional()
export const draftInput = z.object({
  config: CategoryPageConfigV1.optional(), entity_patch: CategoryEntityPatchSchema.optional(),
  draft_id: draftId.optional(), revision: positive.optional(), summary,
}).strict().refine(v => v.config || (v.entity_patch && Object.keys(v.entity_patch).length), 'Missing config or entity_patch')
const liveInput = z.object({
  confirm_publish: z.boolean().optional(), dry_run: z.boolean().optional(), summary,
  expected_live_version: positive.nullable().optional(),
}).strict()
const publication = {
  publish: liveInput.extend({ draft_id: draftId, revision: positive, expected_live_version: positive.nullable() }),
  rollback: liveInput.extend({ version: positive, restore_entity: z.boolean().optional() }),
  reset: liveInput,
}
type Check = (config: CategoryPageConfigV1) => Promise<void>
const selectDraft = `SELECT id AS draft_id,category_id,category_handle,revision::int,draft_json,entity_patch_json,
  expires_at,created_by,updated_by,summary,revoked_at,published_release_id,expires_at<=clock_timestamp() AS expired
  FROM d4u_category_page_draft WHERE site_key='www'`
const visible = 'revoked_at IS NULL AND published_release_id IS NULL'
type DraftRow = Draft & { expired: boolean; revoked_at: unknown; published_release_id: unknown }
function active(row: DraftRow, category?: string): Draft {
  if (!row || (category && row.category_id !== category)) throw new CategoryError(404,'DRAFT_NOT_FOUND')
  if (row.expired || row.revoked_at || row.published_release_id) throw new CategoryError(410,'DRAFT_GONE')
  return { ...row, expires_at: new Date(row.expires_at).toISOString() }
}
function compare(draft: Draft, revision?: number) {
  if (draft.revision !== revision) throw new CategoryError(409,'REVISION_CONFLICT',{
    draft_id: draft.draft_id, current_revision: draft.revision, expected_revision: revision ?? null,
  })
}

export default class CategoryPageService {
  get db() { return sharedPool() }

  async page(key: string, publicOnly = false) {
    const { rows: [row] } = await this.db.query(`SELECT c.id,c.handle,c.name,c.description,c.is_active,c.parent_category_id,
      p.active_version AS live_version,r.config_json AS config,r.config_sha256
      FROM product_category c LEFT JOIN d4u_category_page_pointer p ON p.site_key='www' AND p.category_id=c.id
      LEFT JOIN d4u_category_page_release r ON r.id=p.active_release_id AND r.category_id=c.id AND r.site_key=p.site_key
      WHERE (c.id=$1 OR c.handle=$1) AND c.deleted_at IS NULL AND NOT c.is_internal AND (NOT $2 OR c.is_active)
      ORDER BY (c.id=$1) DESC LIMIT 1`,[key,publicOnly])
    if (!row) throw new CategoryError(404,'CATEGORY_NOT_FOUND')
    const { live_version,config,config_sha256,...entity } = row
    return { category: entity as Entity, live_version: live_version as number|null,
      config: config as CategoryPageConfigV1|null, config_sha256: config_sha256 as string|null }
  }

  async getDraftById(id: string, category?: string) {
    const { rows } = await this.db.query(selectDraft+' AND id=$1',[id])
    return active(rows[0],category)
  }

  async drafts(id: string) {
    return (await this.db.query(`SELECT id AS draft_id,revision::int,updated_at,expires_at,created_by,updated_by
      FROM d4u_category_page_draft WHERE site_key='www' AND category_id=$1 AND ${visible}
      AND expires_at>now() ORDER BY updated_at DESC`,[id])).rows
  }

  async history(id: string, limit: number) {
    return (await this.db.query(`SELECT id AS release_id,version,source_draft_id,rollback_from_version,change_summary,
      config_sha256,published_at,published_by,published_by_name FROM d4u_category_page_release
      WHERE site_key='www' AND category_id=$1 ORDER BY version DESC LIMIT $2`,[id,limit])).rows
  }

  async version(id: string, version: number) {
    const { rows } = await this.db.query(`SELECT config_json AS config,entity_snapshot_json AS entity_snapshot,
      config_sha256,version FROM d4u_category_page_release WHERE site_key='www' AND category_id=$1 AND version=$2`,[id,version])
    if (!rows.length) throw new CategoryError(404,'VERSION_NOT_FOUND')
    return rows[0]
  }

  async save(category: Entity, raw: unknown, actor: Actor, check: Check) {
    const input = draftInput.parse(raw)
    // Reference resolution uses the catalog pool. Do it before taking a lease and row locks.
    if (input.config) await check(input.config)
    const db = await this.db.connect()
    try {
      await db.query('BEGIN')
      const owner = [category.id,actor.user_id]
      if (!input.draft_id) {
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify(['category',...owner])])
        await db.query(`UPDATE d4u_category_page_draft SET revoked_at=now() WHERE site_key='www'
          AND category_id=$1 AND created_by=$2 AND ${visible} AND expires_at<=now()`,owner)
      }
      const { rows } = input.draft_id
        ? await db.query(selectDraft+' AND id=$1 FOR UPDATE',[input.draft_id])
        : await db.query(selectDraft+` AND category_id=$1 AND created_by=$2 AND ${visible} FOR UPDATE`,owner)
      const current = rows.length || input.draft_id ? active(rows[0],category.id) : undefined
      if (current) compare(current,input.revision)
      else if (input.revision) throw new CategoryError(404,'DRAFT_NOT_FOUND')
      const { rows: [live] } = await db.query(`SELECT active_release_id,config_json FROM d4u_category_page_pointer p
        LEFT JOIN d4u_category_page_release r ON r.id=p.active_release_id WHERE p.site_key='www' AND p.category_id=$1`,[category.id])
      const config = CategoryPageConfigV1.parse(input.config ?? current?.draft_json ?? live?.config_json ?? defaultCategoryPage())
      const patch = CategoryEntityPatchSchema.parse({ ...current?.entity_patch_json, ...input.entity_patch })
      const id = current?.draft_id ?? 'cpd_'+randomUUID()
      const values = [id,actor.user_id,actor.name,config,Object.keys(patch).length ? patch : null,input.summary ?? current?.summary]
      if (current) {
        await db.query(`UPDATE d4u_category_page_draft SET updated_by=$2,updated_by_name=$3,draft_json=$4,
          entity_patch_json=$5,summary=$6,revision=revision+1,updated_at=now(),expires_at=now()+interval '7 days'
          WHERE id=$1`,values)
      } else {
        await db.query(`INSERT INTO d4u_category_page_draft (id,created_by,created_by_name,updated_by,updated_by_name,
          draft_json,entity_patch_json,summary,category_id,category_handle,base_release_id,expires_at)
          VALUES ($1,$2,$3,$2,$3,$4,$5,$6,$7,$8,$9,now()+interval '7 days')`,
          [...values,category.id,category.handle,live?.active_release_id])
      }
      const draft = active((await db.query(selectDraft+' AND id=$1',[id])).rows[0])
      await db.query('COMMIT')
      return draft
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    } finally { db.release() }
  }

  async revoke(category: string, id: string, actor: Actor) {
    const { rowCount } = await this.db.query(`UPDATE d4u_category_page_draft SET revoked_at=now(),updated_at=now(),
      updated_by=$3,updated_by_name=$4 WHERE site_key='www' AND category_id=$1 AND id=$2 AND ${visible}`,
      [category,id,actor.user_id,actor.name])
    if (!rowCount) throw new CategoryError(404,'DRAFT_NOT_FOUND')
  }

  async change(_products: unknown, category: Entity, action: keyof typeof publication,
    raw: unknown, actor: Actor, check: Check) {
    const input = action === 'publish' ? { action, ...publication.publish.parse(raw) }
      : action === 'rollback' ? { action, ...publication.rollback.parse(raw) } : { action, ...publication.reset.parse(raw) }
    if (!input.dry_run && input.confirm_publish !== true) throw new CategoryError(400,'CONFIRM_PUBLISH_REQUIRED')
    const { id } = category
    // Catalog reference checks can borrow several connections. Never run them
    // while holding a lease (even a one-connection pool must be sufficient).
    // The locked reads below still decide conflicts and verify the checked JSON.
    let checkedDigest: string | null = null
    let invalidReference: CategoryError | undefined
    if (input.action !== 'reset') {
      const { rows:[source] } = input.action === 'publish'
        ? await this.db.query(`SELECT draft_json AS config FROM d4u_category_page_draft
            WHERE site_key='www' AND category_id=$1 AND id=$2 AND revision=$3
              AND ${visible} AND expires_at>clock_timestamp()`,[id,input.draft_id,input.revision])
        : await this.db.query(`SELECT config_json AS config FROM d4u_category_page_release
            WHERE site_key='www' AND category_id=$1 AND version=$2`,[id,input.version])
      if (source) {
        const config = CategoryPageConfigV1.parse(source.config)
        try {
          await check(config)
        } catch (error) {
          // A stale live version or changed handle takes priority over a bad reference.
          if (!(error instanceof CategoryError)) throw error
          invalidReference = error
        }
        checkedDigest = sha256(JSON.stringify(config))
      }
    }
    return runPgTransaction(async db => {
      // Serialize the first publish too. Dry runs must never materialize a pointer.
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['category-page:'+id])
      const { rows:[pointer] } = await db.query(`SELECT active_version FROM d4u_category_page_pointer
        WHERE site_key='www' AND category_id=$1 FOR UPDATE`,[id])
      const from_version: number|null = pointer?.active_version ?? null
      if (input.expected_live_version !== undefined && input.expected_live_version !== from_version)
        throw new CategoryError(409,'LIVE_VERSION_CONFLICT',{ live_version:from_version })
      const { rows:[entity] } = await db.query(`SELECT name,handle,description,is_active FROM public.product_category
        WHERE id=$1 AND deleted_at IS NULL AND NOT is_internal FOR UPDATE`,[id])
      if (!entity || entity.handle !== category.handle) throw new CategoryError(409,'CATEGORY_CHANGED')
      let config: CategoryPageConfigV1 | undefined
      let patch: CategoryEntityPatch = {}
      let draft: Draft | undefined
      let rollback: number | null = null
      if (input.action === 'publish') {
        draft = active((await db.query<DraftRow>(selectDraft+' AND id=$1 FOR UPDATE',[input.draft_id])).rows[0],id)
        if (draft.category_handle !== entity.handle) throw new CategoryError(409,'CATEGORY_CHANGED')
        compare(draft,input.revision)
        config = CategoryPageConfigV1.parse(draft.draft_json)
        patch = CategoryEntityPatchSchema.parse(draft.entity_patch_json ?? {})
      } else if (input.action === 'rollback') {
        rollback = input.version
        const { rows:[target] } = await db.query(`SELECT config_json,entity_snapshot_json FROM d4u_category_page_release
          WHERE site_key='www' AND category_id=$1 AND version=$2`,[id,rollback])
        if (!target) throw new CategoryError(404,'VERSION_NOT_FOUND')
        config = CategoryPageConfigV1.parse(target.config_json)
        if (input.restore_entity) {
          const { name,description,is_active } = target.entity_snapshot_json
          patch = CategoryEntityPatchSchema.parse({name,description:description ?? '',is_active})
        }
      }
      const digest = config ? sha256(JSON.stringify(config)) : null
      if (digest !== checkedDigest) throw new CategoryError(409,'CATEGORY_CHANGED')
      if (invalidReference) throw invalidReference
      const { rows:[{ next }] } = await db.query(`SELECT coalesce(max(version),0)+1 AS next FROM d4u_category_page_release
        WHERE site_key='www' AND category_id=$1`,[id])
      const version: number|null = config ? next : null
      const result = { from_version,version,config_sha256:digest,rollback_from_version:rollback,
        draft_id:draft?.draft_id,revision:draft?.revision,entity_patch:patch }
      if (input.dry_run) return { ...result,dry_run:true as const }
      const release_id = config ? 'cpr_'+randomUUID() : null
      if (config) {
        let snapshot = entity
        if (Object.keys(patch).length) {
          // The handle and tree (including mpath) are never part of the patch.
          const { rows } = await db.query(`UPDATE public.product_category
            SET name=coalesce($2,name),description=coalesce($3,description),
                is_active=coalesce($4,is_active),updated_at=now()
            WHERE id=$1 AND deleted_at IS NULL AND NOT is_internal
            RETURNING name,handle,description,is_active`,[id,patch.name,patch.description,patch.is_active])
          snapshot = rows[0]
          if (!snapshot || snapshot.handle !== entity.handle) throw new CategoryError(409,'CATEGORY_CHANGED')
        }
        await db.query(`INSERT INTO d4u_category_page_release (id,category_id,version,config_json,entity_snapshot_json,
          source_draft_id,rollback_from_version,change_summary,config_sha256,published_by,published_by_name)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[release_id,id,version,JSON.stringify(config),JSON.stringify(snapshot),
          draft?.draft_id ?? null,rollback,input.summary ?? draft?.summary ?? null,digest,actor.user_id,actor.name])
        if (draft) await db.query(`UPDATE d4u_category_page_draft SET published_release_id=$1,updated_at=now()
          WHERE id=$2`,[release_id,draft.draft_id])
      }
      await db.query(`INSERT INTO d4u_category_page_pointer (category_id,active_release_id,active_version,updated_by,updated_by_name)
        VALUES ($1,$2,$3,$4,$5) ON CONFLICT(site_key,category_id) DO UPDATE SET active_release_id=excluded.active_release_id,
        active_version=excluded.active_version,updated_by=excluded.updated_by,updated_by_name=excluded.updated_by_name,
        updated_at=now()`,[id,release_id,version,actor.user_id,actor.name])
      return { ...result,dry_run:false as const,release_id,live_version:version }
    },this.db)
  }
}

type ScopeLike = {
  resolve<T = any>(key: string, options?: { allowUnregistered?: boolean }): T | undefined
}

let defaultService: CategoryPageService | undefined

export function categoryPageService(scope?: ScopeLike): CategoryPageService {
  const injected = scope?.resolve<CategoryPageService>('categoryPage', { allowUnregistered: true })
  if (injected) return injected
  return (defaultService ??= new CategoryPageService())
}
