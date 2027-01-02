import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { cliActor } from '../catalog-cli/auth'
import { TrackingKeyError } from './envelope'
import type { TrackingDestinationAdapter } from './adapter'
import { channelRows } from './channels'
import { adapterChannel, runtimeAdapters } from './runtime'
import { TRACKING_CHANNELS, TRACKING_ADAPTERS, TRACKING_ENTITIES, TRACKING_EVENTS, TRACKING_ORDER_TYPES, TRACKING_STATUSES, TrackingInputError,
  trackingAdIdentifier, trackingId, trackingInteger, trackingObject, trackingOption, trackingText, type AdminTrackingOverviewResponse, type TrackingAdapterCard,
  type TrackingAttributionRecord, type TrackingOutboxEvent, type TrackingDeliveryLog } from '../../shared/contracts'
import { allowsStaffRequest, currentStaffGrant, type StaffGrant } from '../staff-access'
import { publicEvent, publicTouch, trackingService, type TrackingDatabase } from '../../modules/tracking/service'
import { destinations, dispatcher, trackingDispatcher } from './dispatcher'
import { workerReaders } from './worker-readers'

type Request = AuthenticatedMedusaRequest & {staff_grant?:StaffGrant}

// The global /admin/* chain authenticates IAM and calls requireStaffAccess.
// Check the grant here too, including when development mode skips that middleware.
export function admin(run: (req: Request,res: MedusaResponse,db: TrackingDatabase)=>Promise<unknown>) {
  return async (req: Request,res: MedusaResponse) => {
    res.setHeader('Cache-Control','private, no-store')
    const auth = req.auth_context
    const cli = cliActor(req)
    if (!cli && (!auth?.actor_id || auth.actor_type!=='user')) return res.status(401).json({code:'AUTH_REQUIRED'})
    const grant = cli ? {enabled:true,super_admin:cli.is_super_admin,pages:cli.permissions,create_invoices:false,manage_payment_limit:false}
      : req.staff_grant ?? await currentStaffGrant(auth.actor_id)
    const path = cli ? req.originalUrl.replace('/admin/catalog-cli/tracking/','/admin/tracking/') : req.originalUrl
    if (!allowsStaffRequest(grant,req.method,path)) return res.status(403).json({code:'FORBIDDEN'})
    try { return await run(req,res,trackingService(req.scope).db) }
    catch (error) {
      if (error instanceof TrackingKeyError) return res.status(503).json({code:'TRACKING_KEY_UNAVAILABLE'})
      if (!(error instanceof TrackingInputError)) throw error
      return res.status(400).json({code:'INVALID_TRACKING_INPUT'})
    }
  }
}

export const overview = admin(async (_req,res,db)=>{
  const {zernio,ga4_mp} = destinations()
  const rows = await channelRows(db,true)
  const runtime = Object.keys(rows).length || process.env.META_CAPI_ENABLED || process.env.PINTEREST_CAPI_ENABLED
  const adapters:TrackingDestinationAdapter[] = runtime ? runtimeAdapters(rows) : [zernio,ga4_mp]
  // Legacy clients use this field to confirm real sends. Never hide a live
  // destination behind another adapter's test or preview mode.
  const modes = adapters.filter(a=>a.enabled).map(a=>a.mode)
  const mode = modes.includes('production') ? 'production' : modes.includes('test') ? 'test' : modes[0] ?? (runtime ? 'dry_run' : zernio.mode)
  const stats = await db.query('SELECT status,count(*)::int AS count FROM d4u_tracking_outbox_event GROUP BY status')
  const {rows:[rate]} = await db.query(`SELECT
    count(*) FILTER (WHERE status='sent')::float / nullif(count(*),0) AS success_rate
    FROM d4u_tracking_delivery_log WHERE created_at>=now()-interval '24 hours'
      AND status IN ('sent','failed','partial_failed')`)
  const counts = Object.fromEntries(TRACKING_STATUSES.map(k=>[k,stats.rows.find(r=>r.status===k)?.count ?? 0]))
  const response: AdminTrackingOverviewResponse = {
    mode,enabled_adapters:adapters.flatMap(a=>a.enabled ? [a.name] : []),
    test_code_configured:adapters.some(a=>a.testCodeConfigured),success_rate_24h:rate.success_rate,
    adapter_cards:runtime ? adapters.flatMap<TrackingAdapterCard>(a=>'card' in a ? [a.card as TrackingAdapterCard] :
      a.name==='pinterest_capi' || a.name==='meta_capi' ? [{key:a.name,enabled:a.enabled,mode:a.mode,implemented:true as const,
        status:a.mode==='production' ? 'active' as const : a.mode,note:'Direct CAPI delivery.'}] : []) :
      [zernio.card,ga4_mp.card,{key:'meta_capi',status:'delegated',delegated_to:'zernio',
      implemented:false,enabled:false,note:'Meta CAPI uses the Zernio relay. Direct Graph delivery is disabled to avoid duplicates.'}],
    browser_tracking_note:'Browser tags are configured separately on the storefront. GA4 server delivery covers sign-ups, purchases, refunds and CRM inquiries.',
    counts:counts as AdminTrackingOverviewResponse['counts'],warnings:[...adapters.flatMap(a=>a.warnings ?? []),
      ...(mode==='dry_run' ? ['Dry run only. No network delivery.'] : []),
      ...(mode==='production' ? ['Production mode can send real conversions.'] : [])],
  }
  return res.json(response)
})

function list(events: boolean) {
  return admin(async (req,res,db)=>{
    const filters = events ? ['event_name','status','order_type','channel','q'] : ['id','entity_type','entity_id','ad_id','utm_source']
    const input = trackingObject(req.query,['limit','offset',...filters])
    const limit = trackingInteger(input.limit ?? 25,1,100)
    const offset = trackingInteger(input.offset ?? 0,0,1000000)
    const args: string[] = []
    const clauses: string[] = []
    function add(value: string, expression: string) {
      args.push(value)
      clauses.push(expression.replaceAll('?', '$'+args.length))
    }
    if (input.id) add(trackingId(input.id),'(id=? OR entity_id=?)')
    if (input.channel) {
      const key = trackingOption(input.channel,TRACKING_CHANNELS)
      const adapters = TRACKING_ADAPTERS.filter(a=>adapterChannel(a)===key)
      add(adapters.join(','),"EXISTS (SELECT 1 FROM d4u_tracking_delivery_log l WHERE l.outbox_event_id=d4u_tracking_outbox_event.id AND l.adapter=ANY(string_to_array(?,',')))")
    }
    if (input.status) add(trackingOption(input.status,TRACKING_STATUSES),'status=?')
    if (input.event_name) add(trackingOption(input.event_name,TRACKING_EVENTS),'event_name=?')
    if (input.order_type) add(trackingOption(input.order_type,TRACKING_ORDER_TYPES),'order_type=?')
    if (input.q) add(trackingText(input.q),'(strpos(event_id,?)>0 OR strpos(entity_id,?)>0)')
    if (input.entity_type) add(trackingOption(input.entity_type,TRACKING_ENTITIES),'entity_type=?')
    if (input.entity_id) add(trackingId(input.entity_id),'entity_id=?')
    if (input.ad_id) add(trackingAdIdentifier(input.ad_id),'(first_ad_id=? OR last_ad_id=?)')
    if (input.utm_source) add(trackingText(input.utm_source),'(first_utm_source=? OR last_utm_source=?)')
    const table = events ? 'd4u_tracking_outbox_event' : 'd4u_attribution_record'
    const from = ' FROM '+table+(clauses.length ? ' WHERE '+clauses.join(' AND ') : '')
    const {rows:[{count}]} = await db.query('SELECT count(*)::int AS count'+from,args)
    const sql = 'SELECT *'+from+' ORDER BY created_at DESC,id LIMIT $'+(args.length+1)+' OFFSET $'+(args.length+2)
    const params = [...args,limit,offset]
    const page = {count,limit,offset}
    return events ? res.json({...page,events:(await db.query<TrackingOutboxEvent>(sql,params)).rows.map(publicEvent)})
      : res.json({...page,attributions:(await db.query<TrackingAttributionRecord>(sql,params)).rows.map(row=>({
          ...row,first_touch_json:publicTouch(row.first_touch_json),last_touch_json:publicTouch(row.last_touch_json),
        }))})
  })
}

export const events = list(true)
export const attributions = list(false)
export const detail = admin(async (req,res,db)=>{
  const id = trackingId(req.params.id)
  const {rows:[event]} = await db.query<TrackingOutboxEvent>('SELECT * FROM d4u_tracking_outbox_event WHERE id=$1',[id])
  if (!event) return res.status(404).json({code:'EVENT_NOT_FOUND'})
  const {rows:deliveries} = await db.query<TrackingDeliveryLog>(
    'SELECT * FROM d4u_tracking_delivery_log WHERE outbox_event_id=$1 ORDER BY created_at DESC,id',[id])
  return res.json({event:publicEvent(event),deliveries})
})
export const replay = admin(async (req,res,db)=>{
  trackingObject(req.body ?? {},[])
  const id = trackingId(req.params.id)
  const rowId = cliActor(req) ? (await db.query('SELECT id FROM d4u_tracking_outbox_event WHERE event_id=$1',[id])).rows[0]?.id : id
  const runner = req.scope ? dispatcher(req.scope) : trackingDispatcher(db,workerReaders(db))
  const result = rowId && await runner.replay(rowId)
  return result ? res.json(result) : res.status(409).json({code:'EVENT_NOT_REPLAYABLE'})
})
export const dispatch = admin(async (req,res,db)=>{
  const input = trackingObject(req.body ?? {},['limit'])
  const runner = req.scope ? dispatcher(req.scope) : trackingDispatcher(db,workerReaders(db))
  return res.json(await runner.dispatch(trackingInteger(input.limit ?? 25,1,100)))
})
