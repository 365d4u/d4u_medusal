import { isDeepStrictEqual } from 'node:util'
import { highCustomPinScopes, type PinScope, type PinItem, type PinsDetailResponse, type PinsDiffResponse,
  type PinsHistoryResponse, type PinsListResponse, type PinsMutationResponse, type PinsValidateResponse,
} from '../../shared/contracts/high-custom-pins'
import { database, sha256 } from '../payment-shared/security'
import { normalize, refreshDaily, requests, PinsError, type Reader } from './validation'

export type Change = Exclude<keyof typeof requests,'validate'>
export type Audit = (db:Reader, result:PinsMutationResponse, previous:PinsDetailResponse,before:PinItem[],after:PinItem[])=>Promise<void>

// Keep stable directory keys in storage and audit, never in a shared draft projection.
export const pinEditor = (id:string) => id.startsWith('iam:') ? 'staff' : id

export default class HighCustomPinsService {
  get db() { return database(process.env.DATABASE_URL!) }

  async store(scope:PinScope,hosts:Set<string>):Promise<PinItem[]> {
    const { rows:[live] } = await this.db.query(
      'SELECT live_items_json FROM d4u_high_custom_pin_placement WHERE scope=$1',[scope])
    return refreshDaily(this.db,live?.live_items_json ?? [],hosts)
  }

  async storeAllScopes(hosts:Set<string>) {
    const db = this.db
    const {rows} = await db.query<{scope:PinScope;live_items_json:PinItem[]}>(
      'SELECT scope, live_items_json FROM d4u_high_custom_pin_placement WHERE scope = ANY($1::text[])',
      [highCustomPinScopes])
    const buckets = new Map<PinScope,PinItem[]>(highCustomPinScopes.map(scope=>[scope,[]]))
    // Preserve origin while resolving every linked asset against one live snapshot.
    const items = rows.flatMap(({scope,live_items_json})=>live_items_json.map(item=>({...item,scope})))
    for (const {scope,...item} of await refreshDaily(db,items,hosts)) buckets.get(scope)!.push(item)
    return buckets
  }

  async validate(scope:PinScope,body:unknown,hub=false):Promise<PinsValidateResponse> {
    const items = await normalize(this.db,scope,requests.validate.parse(body).items,hub)
    return {valid:true,items,count:items.length}
  }

  async detail(scope:PinScope, db:Reader=this.db,hub=false):Promise<PinsDetailResponse & {updated_by?:string|null}> {
    const { rows:[row] } = await db.query(`SELECT p.live_version,p.live_items_json,p.updated_at,p.updated_by AS live_by,
      d.revision,d.items_json,d.updated_at AS draft_at,d.updated_by
      FROM (SELECT $1::text AS scope) k LEFT JOIN d4u_high_custom_pin_placement p USING (scope)
      LEFT JOIN d4u_high_custom_pin_draft d USING (scope)`,[scope])
    return { scope,...(hub && {updated_by:row.live_by}),version:row.live_version,items:row.live_items_json ?? [],revision:row.revision ?? 0,
      updated_at:row.updated_at && new Date(row.updated_at).toISOString(),
      draft:row.items_json === null ? null : { items:row.items_json,
        updated_at:new Date(row.draft_at).toISOString(),updated_by:pinEditor(row.updated_by) } }
  }

  async list():Promise<PinsListResponse> {
    const { rows } = await this.db.query(`SELECT scope,p.live_version AS version,p.updated_at,
      coalesce(d.revision,0) AS revision,coalesce(jsonb_array_length(p.live_items_json),0) AS count,
      jsonb_array_length(d.items_json) AS draft_count
      FROM unnest($1::text[]) WITH ORDINALITY AS s(scope,ord)
      LEFT JOIN d4u_high_custom_pin_placement p USING (scope)
      LEFT JOIN d4u_high_custom_pin_draft d USING (scope) ORDER BY ord`,[highCustomPinScopes])
    return {scopes:rows.map(row=>({...row,updated_at:row.updated_at && new Date(row.updated_at).toISOString()}))}
  }

  async history(scope:PinScope):Promise<PinsHistoryResponse> {
    const { rows } = await this.db.query(`SELECT version,summary,jsonb_array_length(items_json) AS count,
      published_at,published_by FROM d4u_high_custom_pin_version WHERE scope=$1 ORDER BY version DESC`,[scope])
    return {scope,versions:rows.map(row=>({...row,published_at:new Date(row.published_at).toISOString()}))}
  }

  async diff(scope:PinScope):Promise<PinsDiffResponse> {
    const {version,revision,items,draft} = await this.detail(scope)
    const old = new Map(items.map(item=>[item.pin_id,item]))
    const next = new Map((draft?.items ?? items).map(item=>[item.pin_id,item]))
    const before = [...old.keys()], after = [...next.keys()]
    return {scope,version,revision,has_draft:!!draft,before,after,
      added:after.filter(id=>!old.has(id)), removed:before.filter(id=>!next.has(id)),
      changed:after.filter(id=>old.has(id) && !isDeepStrictEqual(old.get(id),next.get(id)))}
  }

  private async locked<T>(scope:PinScope, work:(db:Reader)=>Promise<T>) {
    const db = await this.db.connect()
    try {
      await db.query('BEGIN')
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['high-custom-pins:'+scope])
      const result = await work(db)
      await db.query('COMMIT')
      return result
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    } finally { db.release() }
  }

  async change(scope:PinScope,action:Change,body:unknown,actor:string,audit:Audit,
    options:{hub?:boolean;summary?:string;can_manage?:boolean}={}):Promise<PinsMutationResponse> {
    const prepend = action === 'prepend' ? requests.prepend.parse(body) : undefined
    const input = prepend ?? requests[action].parse(body)
    const key = prepend?.idempotency_key
    // Clients re-read locks before a retry. Fingerprint only actor and mutation intent.
    const fingerprint = key && sha256(JSON.stringify([actor,prepend.items,!!prepend.publish,...(options.summary ? [options.summary] : [])]))
    return this.locked(scope,async db=>{
      const state = await this.detail(scope,db)
      const current = {current_revision:state.revision,current_live_version:state.version}
      if (key && !prepend.dry_run) {
        const {rows:[receipt]} = await db.query(`SELECT fingerprint,response_json FROM d4u_high_custom_pin_receipt
          WHERE scope=$1 AND idempotency_key=$2`,[scope,key])
        if (receipt) {
          if (receipt.fingerprint !== fingerprint) throw new PinsError(409,'IDEMPOTENCY_CONFLICT',current)
          return {...receipt.response_json,replayed:true}
        }
      }
      if ((input.expected_revision !== undefined && input.expected_revision !== state.revision) ||
          (input.expected_live_version !== undefined && input.expected_live_version !== state.version))
        throw new PinsError(409,'PINS_CONFLICT',current)
      if ((action === 'publish' || action === 'revoke') && !state.draft) throw new PinsError(404,'DRAFT_NOT_FOUND')
      const publish = ['publish','reset','rollback'].includes(action) || !!prepend?.publish
      const base = state.draft?.items ?? state.items
      let raw:unknown = 'items' in input ? input.items : base
      if (prepend) raw = [...prepend.items,...base]
      if ('version' in input) {
        const {rows:[snapshot]} = await db.query('SELECT items_json FROM d4u_high_custom_pin_version WHERE scope=$1 AND version=$2',
          [scope,input.version])
        if (!snapshot) throw new PinsError(404,'VERSION_NOT_FOUND')
        raw = snapshot.items_json
      }
      const items = action === 'reset' ? [] : action === 'revoke' ? state.items : await normalize(db,scope,raw,options.hub)
      if (action === 'reset' && options.can_manage !== true) throw PinsError.permission('for-you-manage')
      if (publish && action !== 'reset' && items.length === 0)
        throw new PinsError(422,'EMPTY_PUBLISH_USE_RESET',
          'Publishing an empty pin list is not allowed; keep at least 1 item or use reset with manage permission.')
      const summary = options.summary ?? (prepend ? 'Prepend '+prepend.items.length+(publish ? ' and publish' : ' to draft')
        : 'version' in input ? 'Rollback to version '+input.version : action+' '+items.length+' pins')
      const result:PinsMutationResponse = {scope,version:state.version,revision:state.revision,
        count:items.length,summary,publish,dry_run:!!prepend?.dry_run,replayed:false}
      if (result.dry_run) return result
      if (publish) {
        result.version = (state.version ?? 0)+1
        const values = [scope,result.version,JSON.stringify(items),actor]
        await db.query(`INSERT INTO d4u_high_custom_pin_version (scope,version,items_json,published_by,summary)
          VALUES ($1,$2,$3,$4,$5)`,[...values,summary])
        await db.query(`INSERT INTO d4u_high_custom_pin_placement (scope,live_version,live_items_json,updated_by)
          VALUES ($1,$2,$3,$4) ON CONFLICT (scope) DO UPDATE SET
          live_version=$2,live_items_json=$3,updated_by=$4,updated_at=now()`,values)
      }
      // Restore live without destroying unrelated draft edits.
      if (action !== 'rollback') {
        result.revision++
        await db.query(`INSERT INTO d4u_high_custom_pin_draft (scope,revision,items_json,updated_by)
          VALUES ($1,$2,$3,$4) ON CONFLICT (scope) DO UPDATE SET
          revision=$2,items_json=$3,updated_by=$4,updated_at=now()`,
          [scope,result.revision,publish || action === 'revoke' ? null : JSON.stringify(items),actor])
      }
      if (key) await db.query(`INSERT INTO d4u_high_custom_pin_receipt (scope,idempotency_key,fingerprint,response_json,created_by)
        VALUES ($1,$2,$3,$4,$5)`,[scope,key,fingerprint,JSON.stringify(result),actor])
      await audit(db,result,state,publish ? state.items : base,items)
      return result
    })
  }
}

type ScopeLike = {
  resolve<T = any>(key: string, options?: { allowUnregistered?: boolean }): T | undefined
}

let defaultService: HighCustomPinsService | undefined

export function highCustomPinsService(scope?: ScopeLike): HighCustomPinsService {
  const injected = scope?.resolve<HighCustomPinsService>('highCustomPins', { allowUnregistered: true })
  if (injected) return injected
  return (defaultService ??= new HighCustomPinsService())
}
