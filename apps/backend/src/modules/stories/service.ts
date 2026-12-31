import { isDeepStrictEqual } from 'node:util'
import {
  StoryItemsSchema, StoryPlacementSchema, StoriesDraftRequestSchema, StoriesPrependRequestSchema,
  StoriesRevokeRequestSchema, StoriesPublishRequestSchema, StoriesRollbackRequestSchema,
  type StoryPlacement, type StoryItem, type StoreStoriesResponse, type StoriesMutationResponse,
  type StoriesDetailResponse, type StoriesHistoryResponse, type StoriesListResponse,
  type StoriesPrependResponse, type StoriesDiffResponse,
} from '../../shared/contracts/stories'
import type { Connection } from '../customization/store'
import { database, sha256 } from '../payment-shared/security'
import seed from './high-custom.json'

// 90959a08 hot.ts in HOT_STORY_VIDEO_ORDER, including the original 39 cards.
const baseline = StoryItemsSchema.parse(seed)
export class StoriesError extends Error {
  constructor(readonly status:number, readonly code:string, readonly details:object = {}) { super(code) }
}
const requests = {
  draft:StoriesDraftRequestSchema, prepend:StoriesPrependRequestSchema, publish:StoriesPublishRequestSchema,
  revoke:StoriesRevokeRequestSchema, rollback:StoriesRollbackRequestSchema,
}
export type Change = keyof typeof requests
type Result = StoriesMutationResponse | StoriesPrependResponse
export type Audit = (db:Connection, result:Result, previous:number|null) => Promise<void>

function live(placement:StoryPlacement, row:any):StoreStoriesResponse {
  return row?.live_version
    ? { placement, status:'published', version:row.live_version, updated_at:new Date(row.updated_at).toISOString(),
        items:StoryItemsSchema.parse(row.live_items_json) }
    : { placement, status:'uninitialized', version:null, updated_at:null, items:[] }
}

async function release(db:Connection, placement:StoryPlacement, actor:string, version:number, items:StoryItem[], summary:string) {
  const values = [placement,version,JSON.stringify(items),actor]
  await db.query(`INSERT INTO d4u_story_version (placement,version,items_json,published_by,summary)
    VALUES ($1,$2,$3,$4,$5)`,[...values,summary])
  await db.query(`INSERT INTO d4u_story_placement (placement,live_version,live_items_json,updated_by)
    VALUES ($1,$2,$3,$4) ON CONFLICT (placement) DO UPDATE SET
    live_version=$2,live_items_json=$3,updated_by=$4,updated_at=now()`,values)
}

export default class StoriesService {
  get db() { return database(process.env.DATABASE_URL!) }

  async store(placement:StoryPlacement):Promise<StoreStoriesResponse> {
    const { rows } = await this.db.query(`SELECT live_version,live_items_json,updated_at
      FROM d4u_story_placement WHERE placement=$1`,[placement])
    return live(placement,rows[0])
  }

  async detail(placement:StoryPlacement, db:Connection=this.db):Promise<StoriesDetailResponse> {
    const { rows:[row] } = await db.query(`SELECT p.live_version,p.live_items_json,p.updated_at,
      d.revision,d.items_json,d.updated_at AS draft_at,d.updated_by
      FROM (SELECT $1::text AS placement) k LEFT JOIN d4u_story_placement p USING (placement)
      LEFT JOIN d4u_story_draft d USING (placement)`,[placement])
    return { ...live(placement,row), revision:row.revision ?? 0,
      draft:row.items_json === null ? null : { items:StoryItemsSchema.parse(row.items_json),
        updated_at:new Date(row.draft_at).toISOString(), updated_by:row.updated_by },
      baseline_items:placement === 'high-custom' && !row.live_version ? structuredClone(baseline) : null }
  }

  async list():Promise<StoriesListResponse> {
    const placements = await Promise.all(StoryPlacementSchema.options.map(async placement => {
      const { status,version,updated_at,items,revision,draft } = await this.detail(placement)
      return { placement,status,version,updated_at,count:items.length,revision,draft_count:draft?.items.length ?? null }
    }))
    return { placements }
  }

  async history(placement:StoryPlacement):Promise<StoriesHistoryResponse> {
    const { rows } = await this.db.query(`SELECT version,summary,jsonb_array_length(items_json) AS count,
      published_at,published_by FROM d4u_story_version WHERE placement=$1 ORDER BY version DESC`,[placement])
    return { placement,versions:rows.map(row => ({ ...row,published_at:new Date(row.published_at).toISOString() })) }
  }

  async diff(placement:StoryPlacement):Promise<StoriesDiffResponse> {
    const { version,revision,items,draft,baseline_items } = await this.detail(placement)
    const base = baseline_items ?? items
    const old = new Map(base.map(item => [item.id,item]))
    const next = new Map((draft?.items ?? base).map(item => [item.id,item]))
    const before = [...old.keys()], after = [...next.keys()]
    return { placement,version,revision,has_draft:!!draft,before,after,
      added:after.filter(id => !old.has(id)), removed:before.filter(id => !next.has(id)),
      changed:after.filter(id => old.has(id) && !isDeepStrictEqual(old.get(id),next.get(id))) }
  }

  private async locked<T>(placement:StoryPlacement, work:(db:Connection)=>Promise<T>) {
    const db = await this.db.connect()
    try {
      await db.query('BEGIN')
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['stories:'+placement])
      const result = await work(db)
      await db.query('COMMIT')
      return result
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    } finally { db.release() }
  }

  async bootstrap(actor:string) {
    return this.locked('high-custom',async db => {
      const state = await this.detail('high-custom',db)
      if (state.version !== null) return state.version
      await release(db,'high-custom',actor,1,baseline,'Bootstrap 53 stories')
      return 1
    })
  }

  async change(placement:StoryPlacement, action:Change, body:unknown, actor:string, audit:Audit):Promise<Result> {
    const prepend = action === 'prepend' ? StoriesPrependRequestSchema.parse(body) : undefined
    const input = prepend ?? requests[action].parse(body)
    const key = prepend?.idempotency_key
    const fingerprint = key && sha256(JSON.stringify([actor,prepend?.items,!!prepend?.publish]))
    return this.locked(placement,async db => {
      const state = await this.detail(placement,db)
      if (key && !prepend?.dry_run) {
        const { rows:[receipt] } = await db.query(`SELECT fingerprint,result FROM d4u_story_prepend_receipt
          WHERE placement=$1 AND idempotency_key=$2`,[placement,key])
        if (receipt) {
          if (receipt.fingerprint !== fingerprint) throw new StoriesError(409,'IDEMPOTENCY_CONFLICT')
          return { ...receipt.result,replayed:true }
        }
      }
      if ((input.expected_revision !== undefined && input.expected_revision !== state.revision) ||
          (input.expected_live_version !== undefined && input.expected_live_version !== state.version))
        throw new StoriesError(409,'STORIES_CONFLICT',{ current_revision:state.revision,current_live_version:state.version })

      const current = state.baseline_items ?? state.items
      const base = state.draft?.items ?? current
      const publish = action === 'publish' || action === 'rollback' || !!prepend?.publish
      if ((action === 'publish' || action === 'revoke') && !state.draft) throw new StoriesError(404,'DRAFT_NOT_FOUND')
      let items = 'items' in input ? input.items : base
      let summary = action + ' ' + items.length + ' stories'
      if (prepend) {
        const ids = new Set(base.map(item => item.id))
        if (prepend.items.some(item => ids.has(item.id))) throw new StoriesError(409,'DUPLICATE_STORY_ID')
        items = [...prepend.items,...base]
        summary = 'Prepend ' + prepend.items.length + (publish ? ' and publish' : ' to draft')
      } else if ('version' in input) {
        const { rows:[snapshot] } = await db.query('SELECT items_json FROM d4u_story_version WHERE placement=$1 AND version=$2',
          [placement,input.version])
        if (!snapshot) throw new StoriesError(404,'VERSION_NOT_FOUND')
        items = StoryItemsSchema.parse(snapshot.items_json)
        summary = 'Rollback to version ' + input.version
      } else if (action === 'revoke') items = current

      let version = state.version, revision = state.revision
      if (!prepend?.dry_run) {
        // Only a publishing operation can change public state. Preserve the legacy rail as v1.
        if (publish && state.baseline_items) {
          version = 1
          await release(db,placement,actor,version,baseline,'Bootstrap 53 stories')
        }
        if (publish) {
          version = (version ?? 0)+1
          await release(db,placement,actor,version,items,summary)
        }
        // Rollback moves live only. Keep any independent work in progress.
        if (action !== 'rollback') {
          revision++
          await db.query(`INSERT INTO d4u_story_draft (placement,revision,items_json,idempotency_key,updated_by)
            VALUES ($1,$2,$3,$4,$5) ON CONFLICT (placement) DO UPDATE SET
            revision=$2,items_json=$3,idempotency_key=$4,updated_by=$5,updated_at=now()`,
            [placement,revision,publish || action === 'revoke' ? null : JSON.stringify(items),key ?? null,actor])
        }
      }
      const result = { placement,version,revision,count:items.length,summary }
      const response:Result = !prepend ? result : { ...result,dry_run:!!prepend.dry_run,publish,replayed:false,
        added:prepend.items.length,previous_count:base.length,first_id:items[0].id,last_id:items[items.length-1].id,
        previous_first_id:base[0]?.id ?? null,previous_last_id:base[base.length-1]?.id ?? null,
        order_preserved:base.every((item,i) => items[i+prepend.items.length].id === item.id) }
      if (!prepend?.dry_run) {
        if (key) await db.query(`INSERT INTO d4u_story_prepend_receipt (placement,idempotency_key,fingerprint,result)
          VALUES ($1,$2,$3,$4)`,[placement,key,fingerprint,JSON.stringify(response)])
        await audit(db,response,state.version)
      }
      return response
    })
  }
}

type ScopeLike = {
  resolve<T = any>(key: string, options?: { allowUnregistered?: boolean }): T | undefined
}

let defaultService: StoriesService | undefined

export function storiesService(scope?: ScopeLike): StoriesService {
  const injected = scope?.resolve<StoriesService>('stories', { allowUnregistered: true })
  if (injected) return injected
  return (defaultService ??= new StoriesService())
}
