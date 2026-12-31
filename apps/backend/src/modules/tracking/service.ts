import { openTracking, sealTracking, TrackingKeyError } from '../../lib/tracking/envelope'
import { graphileTracking, queueTracking } from '../../lib/tracking/queue'
import { websiteTransaction } from '../../worker/enqueue'
import { randomUUID } from 'node:crypto'
import { boundMetaFbc, metaFbc } from '../../shared/contracts'
import { database } from '../payment-shared/security'
import type { AttributionSnapshot, AttributionTouch, StandardTrackingEvent, TrackingAttributionRecord,
  TrackingEntityType, TrackingOutboxEvent } from '../../shared/contracts'

// Server-only JSONB fields. The Store parsers do not accept either key from clients.
export interface TrackingClient {
  client_enc?: string
  client_ip_address?: string
  client_user_agent?: string
}

// Request context travels separately from attribution. In particular a payment
// submission can keep attribution empty without losing its own transport hints.
export type TrackingPayload = StandardTrackingEvent & { client?: TrackingClient }

function protectClient<T extends TrackingClient>(value:T) {
  const {client_ip_address,client_user_agent,...rest} = value
  if (!client_ip_address && !client_user_agent) return rest
  try {
    return {...rest,client_enc:sealTracking('device',{...(client_ip_address && {client_ip_address}),
      ...(client_user_agent && {client_user_agent})})}
  } catch (error) {
    if (!(error instanceof TrackingKeyError)) throw error
    return rest
  }
}
function protectedTouch(touch?:AttributionTouch & TrackingClient | null) {
  return touch && protectClient(touch)
}
export function deliveryPayload(payload:TrackingPayload):TrackingPayload {
  function device(value?:TrackingClient|null) {
    if (!value?.client_enc) return value
    try { return openTracking('device',value.client_enc) }
    catch { return {} } // Optional hints must not block a receipt after key rotation.
  }
  const {client,attribution} = payload
  const last = attribution.last_touch as AttributionTouch & TrackingClient | undefined
  return {...payload,client:device(client) ?? undefined,attribution:{...attribution,
    ...(last?.client_enc && {last_touch:{...last,...device(last)}})}}
}

export function publicTouch(touch?: AttributionTouch & TrackingClient | null) {
  if (!touch) return touch
  const {client_enc,client_ip_address,client_user_agent,ga_client_id,ga_session_id,...source} = touch
  return source
}

export interface TrackingDatabase {
  query<T extends Record<string,any> = Record<string,any>>(sql: string, params?: any[]): Promise<{ rows: T[] }>
}
export type TrackingTarget = { entity_type: TrackingEntityType; entity_id: string; customer_id?: string | null }
const first = ['utm_source','utm_campaign','ad_id'] as const
const last = ['utm_source','utm_medium','utm_campaign','ad_id','adset_id','campaign_id'] as const
const clicks = ['gclid','ttclid','fbp','epik'] as const
const meta = ['fbclid','fbc'] as const
const hasMeta = (touch?: AttributionTouch | null) => touch?.fbc != null || touch?.fbclid != null

// Only carry a dated cookie across touches. Copying a bare ID here would
// silently give it the time of the next (possibly unrelated) campaign.
export function storeLastTouch(next: AttributionTouch | null | undefined, saved: AttributionSnapshot) {
  if (!next) return saved.last_touch
  if (next.fbp == null && saved.last_touch?.fbp) next = {...next,fbp:saved.last_touch.fbp}
  if (next.fbc != null) return next
  const fbc = boundMetaFbc(saved)
  if (!fbc) return next
  if (next.fbclid == null || metaFbc({fbclid:next.fbclid,fbc})) return {...next,fbc}
  // Delayed requests can repeat an earlier raw ID after the SDK has
  // supplied a newer cookie. Compare only the clicks' own observations.
  const incoming = boundMetaFbc({first_touch:saved.first_touch,last_touch:next})
  if (!incoming || incoming.split('.')[2]>=fbc.split('.')[2]) return next
  const {fbclid,...rest} = next
  return {...rest,fbc}
}

export function snapshot(record?: TrackingAttributionRecord): AttributionSnapshot {
  if (!record) return {}
  const {anonymous_id,crm_contact_id,zernio_visitor_id,first_touch_json,last_touch_json} = record
  // Preserve intervening click IDs for inheritance and delivery without changing the raw touch.
  const last = last_touch_json && {...last_touch_json}
  if (last) for (const key of clicks) {
    if (last[key] == null && record[key] != null && record[key] !== first_touch_json?.[key]) last[key] = record[key]
  }
  let first = first_touch_json
  if (last?.fbclid != null && last.fbc == null && record.fbc && metaFbc({fbclid:last.fbclid,fbc:record.fbc}))
    last.fbc = record.fbc
  if (last && !hasMeta(last) && hasMeta(record)) {
    // Older records can have independent, conflicting columns. Never attach
    // an undated ID to last.captured_at or fall through to another click.
    const fbc = metaFbc(record)
    if (fbc) {
      last.fbc = fbc
      if (record.fbclid) last.fbclid = record.fbclid
    }
  }
  // A later non-click Store request can replace last_touch. Keep a rejected
  // intervening click from exposing an older first-touch click in that case.
  const rejected = hasMeta(last) ? !boundMetaFbc({first_touch:first,last_touch:last})
    : hasMeta(record) && (record.fbc != null || record.fbclid!==first?.fbclid)
  if (first && metaFbc(first) && rejected) {
    const {fbclid,fbc,...rest} = first
    first = rest
  }
  return {anonymous_id,crm_contact_id,zernio_visitor_id,first_touch:first,last_touch:last}
}

// The conflict row lock serializes concurrent arrivals. Keep the denormalized
// dimensions on the exact same branch as their JSON touch.
const immutable = "a.source_locked AND (a.crm_contact_id IS NOT NULL OR a.entity_type IN ('custom_order','order','invoice'))"
// An SDK cookie or server hint may arrive just after its source. On equal
// timestamps, only allow enrichment of that same touch, never reattribute it.
const sourceFields = (row: string) =>
  `(${row}.last_touch_json - ARRAY['fbp','fbc','ttp','ga_client_id','ga_session_id','client_enc','client_ip_address','client_user_agent'])`
// A direct cart sync can arrive after the campaign. Refresh only the hints
// under the same conflict lock, without replacing the touch or its click time.
const cartHintsOnly = `a.entity_type='cart' AND a.last_touch_json IS NOT NULL AND
  EXCLUDED.last_touch_json - ARRAY['client_enc','client_ip_address','client_user_agent']='{}'::jsonb`
const advance = `EXCLUDED.last_touch_json IS NOT NULL AND (a.last_touch_json IS NULL OR
  a.last_touch_json->>'captured_at' IS NULL OR
  EXCLUDED.last_touch_json->>'captured_at' > a.last_touch_json->>'captured_at' OR
  ${sourceFields('EXCLUDED')} = ${sourceFields('a')})`
const firstColumns = ['first_touch_json',...first.map(k=>'first_'+k)]
const adColumns = ['ad_id','ad_account_id','platform'] as const
const lastColumns = ['last_touch_json',...last.map(k=>'last_'+k),...adColumns]
const dimensions = [...firstColumns,...lastColumns,...clicks,...meta]
// Select both columns on the same branch, including a NULL counterpart.
// A cookie-only touch clears the previous raw ID. Repeated raw IDs keep
// the existing date (the suffix begins after "fb.1.<13 digits>.").
const replaceMeta = `(${advance}) AND
  (EXCLUDED.last_touch_json->>'fbclid' IS NOT NULL OR EXCLUDED.last_touch_json->>'fbc' IS NOT NULL)
  AND NOT (EXCLUDED.last_touch_json->>'fbc' IS NULL AND a.fbc IS NOT NULL
    AND EXCLUDED.fbclid IS NOT NULL AND substring(a.fbc from 20)=EXCLUDED.fbclid)`
const mergeSql = `INSERT INTO d4u_attribution_record AS a
  (id,entity_type,entity_id,customer_id,anonymous_id,crm_contact_id,zernio_visitor_id,source_locked,${dimensions.join(',')})
  VALUES (${Array.from({length:8+dimensions.length},(_,i)=>'$'+(i+1)).join(',')})
  ON CONFLICT (entity_type,entity_id) DO UPDATE SET
    customer_id=coalesce(a.customer_id,EXCLUDED.customer_id),
    anonymous_id=coalesce(a.anonymous_id,EXCLUDED.anonymous_id),
    zernio_visitor_id=coalesce(a.zernio_visitor_id,EXCLUDED.zernio_visitor_id),
    crm_contact_id=CASE WHEN a.source_locked THEN a.crm_contact_id ELSE EXCLUDED.crm_contact_id END,
    source_locked=a.source_locked OR EXCLUDED.source_locked, updated_at=now(),
    ${firstColumns.map(k=>k+'=CASE WHEN a.first_touch_json IS NULL THEN EXCLUDED.'+k+' ELSE a.'+k+' END').join(',\n    ')},
    ${lastColumns.map(k=>`${k}=CASE WHEN ${cartHintsOnly} THEN a.${k}${k==='last_touch_json' ? ' || EXCLUDED.last_touch_json' : ''}
      WHEN ${advance} THEN EXCLUDED.${k} ELSE a.${k} END`).join(',\n    ')},
    ${meta.map(k=>`${k}=CASE WHEN ${replaceMeta} THEN EXCLUDED.${k}
      WHEN a.fbclid IS NOT NULL OR a.fbc IS NOT NULL THEN a.${k}
      ELSE coalesce(a.first_touch_json,EXCLUDED.first_touch_json)->>'${k}' END`).join(',\n    ')},
    ${clicks.map(k=>k+"=coalesce((CASE WHEN "+advance+" THEN EXCLUDED.last_touch_json ELSE a.last_touch_json END)->>'"+k+
      "',a."+k+",coalesce(a.first_touch_json,EXCLUDED.first_touch_json)->>'"+k+"')").join(',\n    ')}
  WHERE NOT (${immutable})
  RETURNING *`

export async function attribution(db: TrackingDatabase, type: TrackingEntityType, id: string) {
  return (await db.query<TrackingAttributionRecord>(
    'SELECT * FROM d4u_attribution_record WHERE entity_type=$1 AND entity_id=$2',[type,id])).rows[0]
}

// Serialize competing claims on the session itself, including a browser sync
// that races the post-registration projection. A different owner gets no row.
const claimSession = `UPDATE d4u_attribution_record SET customer_id=$2,updated_at=now()
  WHERE entity_type='session' AND entity_id=$1 AND (customer_id IS NULL OR customer_id=$2)
  RETURNING *`

export async function sessionSource(db: TrackingDatabase, anonymousId: string, actor?: string) {
  if (actor) return (await db.query<TrackingAttributionRecord>(claimSession,[anonymousId,actor])).rows[0]
  const session = await attribution(db,'session',anonymousId)
  return session?.customer_id ? undefined : session
}

export async function inheritRegistrationAttribution(db: TrackingDatabase, anonymousId: string, customerId: string) {
  // Copy raw touches and retained click/cookie columns together. An existing
  // customer record always wins, including a concurrent insert or a CRM lock.
  const fields = ['zernio_visitor_id','source_locked',...dimensions].join(',')
  await db.query(`WITH session_source AS (${claimSession})
    INSERT INTO d4u_attribution_record (id,entity_type,entity_id,customer_id,anonymous_id,${fields})
    SELECT $3,'customer',$2,$2,$1,${fields} FROM session_source
    ON CONFLICT (entity_type,entity_id) DO NOTHING`,[anonymousId,customerId,randomUUID()])
}

export async function mergeAttribution(db: TrackingDatabase, target: TrackingTarget, input: AttributionSnapshot, lock = false) {
  const f = input.first_touch, l = input.last_touch ?? f
  // Store original JSON and a dated pair separately. No conversion clock.
  const pair = hasMeta(l) ? l : f
  const json = (touch?: AttributionTouch | null) => touch ? JSON.stringify(protectedTouch(touch)) : null
  const result = await db.query<TrackingAttributionRecord>(mergeSql,[
    randomUUID(),target.entity_type,target.entity_id,target.customer_id,input.anonymous_id,input.crm_contact_id,
    input.zernio_visitor_id,lock || !!(f || input.crm_contact_id),
    json(f),...first.map(k=>f?.[k]),json(l),...last.map(k=>l?.[k]),...adColumns.map(k=>l?.[k]),...clicks.map(k=>l?.[k] ?? f?.[k]),
    pair?.fbclid,pair?.fbclid == null ? pair?.fbc : boundMetaFbc(input),
  ].map(v=>v ?? null))
  return result.rows[0] ?? await attribution(db,target.entity_type,target.entity_id)
}

export async function enqueue(db: TrackingDatabase, target: TrackingTarget, event: TrackingPayload) {
  const {event_id,event_name,source,order_type,payment_stage,currency,value_cents} = event
  const {first_touch,last_touch} = event.attribution
  const payload = {...event,...(event.client && {client:protectClient(event.client)}),
    attribution:{...event.attribution,first_touch:protectedTouch(first_touch),last_touch:protectedTouch(last_touch)}}
  const insert = (connection: TrackingDatabase) => connection.query<{id:string;source:string;max_retries:number}>(`INSERT INTO d4u_tracking_outbox_event
    (id,event_id,event_name,source,entity_type,entity_id,customer_id,order_type,payment_stage,currency,value_cents,payload_json)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (event_id) DO NOTHING RETURNING id,source,max_retries`,
    [randomUUID(),event_id,event_name,source,target.entity_type,target.entity_id,target.customer_id ?? null,
      order_type,payment_stage,currency,value_cents,JSON.stringify(payload)])
  if (!graphileTracking()) return !!(await insert(db)).rows.length
  return websiteTransaction(db,async tx=>{
    const {rows:[row]} = await insert(tx)
    if (!row) return false
    await queueTracking(tx,row)
    return true
  })
}

export function publicEvent({lease_token,...row}: TrackingOutboxEvent & { lease_token?: string }): TrackingOutboxEvent {
  const {attribution,client,...event} = row.payload_json as TrackingPayload
  return {...row,value_cents:event.value_cents,payload_json:{...event,attribution:{
    ...attribution,first_touch:publicTouch(attribution.first_touch),last_touch:publicTouch(attribution.last_touch),
  }}}
}

type ScopeLike = {
  resolve<T = any>(key: string, options?: { allowUnregistered?: boolean }): T | undefined
}

export default class TrackingService {
  get db(): TrackingDatabase { return database(process.env.DATABASE_URL!) }
  merge(target: TrackingTarget, input: AttributionSnapshot, lock = false) {
    return mergeAttribution(this.db,target,input,lock)
  }
  enqueue(target: TrackingTarget, event: TrackingPayload) { return enqueue(this.db,target,event) }
}

let defaultService: TrackingService | undefined

export function trackingService(scope?: ScopeLike): TrackingService {
  const injected = scope?.resolve<TrackingService>('tracking', { allowUnregistered: true })
  if (injected) return injected
  return (defaultService ??= new TrackingService())
}
