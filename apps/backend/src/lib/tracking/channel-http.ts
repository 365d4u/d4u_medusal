import { publishedRules } from './rules'
import { randomUUID } from 'node:crypto'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import type TrackingService from '../../modules/tracking/service'
import { TRACKING_CHANNELS, TRACKING_DELIVERY_MODES, TRACKING_ENGINES, parseTrackingPublicConfig,
  trackingInteger, trackingObject, trackingOption, TrackingInputError, type AdminTrackingChannel,
  type StandardTrackingEvent, type TrackingChannelKey } from '../../shared/contracts'
import { websiteTransaction } from '../../worker/enqueue'
import { markAuditCommitted, staffAuditIdentity } from '../staff-audit'
import { cliActor } from '../catalog-cli/auth'
import { revalidateTrackingConfig } from '../catalog-cli/revalidate'
import { hubActor } from '../marketing-hub/auth'
import { productionGates } from './adapter'
import { admin } from './admin-http'
import { channelRows, channelSettings, credentials, parseSecrets, publicChannels, secretStatus, storeConfig } from './channels'
import { sealTracking, TrackingKeyError } from './envelope'
import { directAdapter, deliveryChannels } from './runtime'

export async function storeTrackingConfig(req:MedusaRequest,res:MedusaResponse) {
  const db = req.scope.resolve<TrackingService>('tracking').db
  const [rows,rules] = await Promise.all([channelRows(db),publishedRules(db)])
  const config = {...storeConfig(rows),...rules}
  res.setHeader('Cache-Control','public, max-age=60, stale-while-revalidate=300')
  return res.json(config)
}

export const channels = admin(async (_req,res,db)=>{
  const rows = await channelRows(db,true)
  const configs = publicChannels(rows)
  const stats = await db.query<AdminTrackingChannel['stats_24h'] & {channel:string}>(`WITH attempts AS (
    SELECT CASE adapter WHEN 'meta_capi' THEN 'meta' WHEN 'zernio' THEN 'meta' WHEN 'pinterest_capi' THEN 'pinterest'
        WHEN 'ga4_mp' THEN 'ga4' ELSE regexp_replace(adapter,'^zernio_','') END AS channel,
      status,duration_ms,http_status,created_at
    FROM d4u_tracking_delivery_log WHERE created_at>=now()-interval '24 hours'
      AND status IN ('sent','failed','partial_failed'))
    SELECT channel,count(*) FILTER (WHERE status='sent')::int AS sent,
      count(*) FILTER (WHERE status<>'sent')::int AS failed,
      count(*) FILTER (WHERE status='sent')::float/count(*) AS rate,
      percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms,
      (array_agg(coalesce('HTTP '||http_status,'Delivery failed') ORDER BY created_at DESC)
        FILTER (WHERE status<>'sent'))[1] AS last_error
    FROM attempts GROUP BY channel`)
  return res.json({channels:TRACKING_CHANNELS.map((channel):AdminTrackingChannel=>{
    const {mode,delivery_engine,version,test_event_code} = channelSettings(channel,rows)
    let secret
    try { secret = secretStatus(channel,credentials(channel,rows[channel]),delivery_engine==='zernio') }
    catch (error) {
      if (!(error instanceof TrackingKeyError)) throw error
      secret = {has_secret:true,secret_hint:null}
    }
    const {sent,failed,rate,p95_ms,last_error} = stats.rows.find(s=>s.channel===channel) ??
      {sent:0,failed:0,rate:null,p95_ms:null,last_error:null}
    return {channel,public_config:configs[channel],mode,delivery_engine,version,test_event_code,...secret,
      production_gates:productionGates(),stats_24h:{sent,failed,rate,p95_ms,last_error}}
  })})
})

export function aiActor(req:MedusaRequest) {
  return String(req.headers?.['x-d4u-actor-mode'] ?? '').split(',').some(s=>/^ai(?:_assisted)?$/i.test(s.trim())) ||
    hubActor(req)?.actor_mode==='ai_assisted'
}

function channelKey(req:MedusaRequest) { return trackingOption(req.params.channel,TRACKING_CHANNELS) }
function secretInput(channel:TrackingChannelKey,body:unknown) {
  if ((body as {clear?:unknown})?.clear===true) {
    trackingObject(body,['clear'])
    return null
  }
  return parseSecrets(channel,body)
}

function save(secret:boolean) {
  return admin(async (req,res,db)=>{
    const started = Date.now()
    const channel = channelKey(req)
    const ai = aiActor(req)
    if (secret && ai) return res.status(403).json({code:'AI_SECRET_WRITE_FORBIDDEN'})
    if (secret && !req.secure) return res.status(403).json({code:'HTTPS_REQUIRED'})
    const input = secret ? {} : trackingObject(req.body,['public_config','mode','delivery_engine','test_event_code','expected_version'])
    if (ai && input.mode==='production') return res.status(403).json({code:'AI_PRODUCTION_MODE_FORBIDDEN'})
    const expected = input.expected_version===undefined ? undefined : trackingInteger(input.expected_version,0,2147483646)
    const config = secret ? undefined : parseTrackingPublicConfig(channel,input.public_config)
    const mode = input.mode===undefined ? undefined : trackingOption(input.mode,TRACKING_DELIVERY_MODES)
    const engine = input.delivery_engine===undefined ? undefined : trackingOption(input.delivery_engine,TRACKING_ENGINES)
    if (engine==='zernio' && !deliveryChannels.some(k=>k===channel)) throw new TrackingInputError()
    const code = input.test_event_code
    if (code!=null && (typeof code!=='string' || !/^[\w.-]{1,128}$/.test(code))) throw new TrackingInputError()
    const values = secret ? secretInput(channel,req.body) : undefined
    const encrypted = values ? sealTracking('channel:'+channel,values) : null
    const actor = staffAuditIdentity(req)
    const openId = actor.actor_open_id
    if (!openId) return res.status(403).json({code:'STAFF_OPEN_ID_REQUIRED'})
    const gates = productionGates()
    const result = await websiteTransaction(db,async tx=>{
      // Lock absent rows as well. Version zero means "still using environment defaults".
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['d4u:tracking:'+channel])
      const rows = await channelRows(tx,true)
      const old = channelSettings(channel,rows)
      if (expected!==undefined && old.version!==expected) return
      const nextMode = mode ?? old.mode
      if (ai && nextMode==='production') return {code:'AI_PRODUCTION_MODE_FORBIDDEN'}
      const nextEngine = engine ?? old.delivery_engine
      if (values?.zernio_api_key && Object.keys(values).length===1 && nextEngine!=='zernio') throw new TrackingInputError()
      const nextCode = code===undefined ? old.test_event_code : code
      const publicConfig = config ?? publicChannels(rows)[channel]
      const {rows:[saved]} = await tx.query(`INSERT INTO d4u_tracking_channel_config AS c
        (channel,public_config_json,secret_config_enc,delivery_engine,mode,test_event_code,updated_by_open_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (channel) DO UPDATE SET public_config_json=EXCLUDED.public_config_json,
          secret_config_enc=CASE WHEN $8 THEN EXCLUDED.secret_config_enc ELSE c.secret_config_enc END,
          delivery_engine=EXCLUDED.delivery_engine,mode=EXCLUDED.mode,test_event_code=EXCLUDED.test_event_code,
          updated_by_open_id=EXCLUDED.updated_by_open_id,version=c.version+1,updated_at=now()
        RETURNING version`,[channel,JSON.stringify(publicConfig),encrypted,nextEngine,nextMode,nextCode,openId,secret])
      const status = secretStatus(channel,values ?? credentials(channel,undefined),nextEngine==='zernio')
      const cli = cliActor(req)
      const route = '/admin/'+(cli ? 'catalog-cli/' : '')+'tracking/channels/:channel'+(secret ? '/secret' : '')
      const audit = {id:randomUUID(),request_id:randomUUID(),occurred_at:new Date().toISOString(),...actor,
        ...(cli && {source_channel:'cli',actor_type:'cli_staff',cli_version:req.get('x-d4u-cli-version'),
          cli_command:secret ? 'tracking secret set' : 'tracking channel set'}),
        http_method:'PUT',route_template:route,action:'PUT '+route,resource_type:'tracking_channel',resource_id:channel,
        status_code:200,outcome:'success',duration_ms:Date.now()-started,
        safe_summary_json:{actor_mode:ai ? 'ai_assisted' : 'human',version:saved.version,previous_version:old.version,
          body_keys:secret ? Object.keys(values ?? {clear:true}) : Object.keys(input).filter(k=>k!=='expected_version'),
          query_keys:[],...(secret && {secret_hint:values ? status.secret_hint : null})}}
      await tx.query('INSERT INTO public.d4u_staff_audit_log SELECT * FROM jsonb_populate_record(NULL::public.d4u_staff_audit_log,$1::jsonb)',
        [JSON.stringify(audit)])
      return secret ? status : {channel,version:saved.version,public_config:publicConfig,mode:nextMode,
        delivery_engine:nextEngine,test_event_code:nextCode,production_gates:gates}
    })
    if (!result) return res.status(409).json({code:'TRACKING_VERSION_CONFLICT'})
    if ('code' in result) return res.status(403).json(result)
    markAuditCommitted(req)
    revalidateTrackingConfig()
    return res.json(result)
  })
}
export const updateChannel = save(false)
export const updateSecret = save(true)

export const testEvent = admin(async (req,res,db)=>{
  const channel = trackingOption(req.params.channel,['meta','pinterest','ga4'] as const)
  const input = trackingObject(req.body ?? {},['event'])
  const name = trackingOption(input.event ?? 'purchase',['purchase','lead'] as const)
  const purchase = name==='purchase'
  const id = 'test_'+randomUUID()
  const event:StandardTrackingEvent = {event_name:name,event_id:purchase ? 'std_pay_'+id : id,event_time:new Date().toISOString(),
    source:'server',order_type:purchase ? 'standard' : null,payment_stage:purchase ? 'standard_full' : null,
    currency:purchase ? 'USD' : null,value_cents:purchase ? 100 : null,items:[],attribution:{},metadata:{}}
  const adapter = directAdapter(channel,await channelRows(db,true),true)
  const start = Date.now()
  const result = await adapter.deliver(event,{email:'test@example.invalid',externalId:id})
  return res.json({status:result.status,http_status:result.httpStatus ?? null,duration_ms:Date.now()-start,
    summary:result.response ?? {},error:result.error ?? null})
})
