import { createHash, randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import type { TrackingDatabase } from '../../modules/tracking/service'
import {
  validateTrackingRules, TRACKING_AD_KEYS, trackingRuleContext, trackingRuleMismatch, trackingRuleParams,
  trackingObject, trackingInteger, trackingText, TrackingInputError, parseStoreTrackingRuleEvent,
  type AdminTrackingRulesResponse, type TrackingRulesDocument, type TrackingRuleIssue, type TrackingRule, type PublishedTrackingRule, type TrackingRuleQuery,
} from '../../shared/contracts'
import { managementAudit, upsertContent, withContentLocks } from '../store-management'
import { revalidateTrackingConfig } from '../catalog-cli/revalidate'
import { channelRows, publicChannels } from './channels'

const key = 'settings:tracking-rules'
export class RuleConflict extends Error {
  constructor(readonly revision:string) { super('Tracking rules changed. Reload before saving.') }
}
export class InvalidRules extends TrackingInputError {
  constructor(readonly errors:TrackingRuleIssue[]) { super('Invalid tracking rules') }
}

export const validateRules = validateTrackingRules

function checked(input:unknown) {
  const result = validateRules(input)
  if (result.errors.length) throw new InvalidRules(result.errors)
  return result.rules
}

function versioned(document:TrackingRulesDocument) {
  const revision = createHash('sha256').update(JSON.stringify(document)).digest('hex')
  return {document,revision}
}
export async function getRulesDocument(db:TrackingDatabase) {
  const {rows:[row]} = await db.query<{payload:TrackingRulesDocument}>(
    'SELECT payload FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL',[key])
  return versioned(row?.payload ?? {schema_version:1,
    draft:{version:0,updated_at:new Date(0).toISOString(),updated_by:'',rules:[]},published:null,history:[]})
}
export function rulesSummary({document,revision}:ReturnType<typeof versioned>):AdminTrackingRulesResponse {
  const {history,...rest} = document
  return {...rest,revision,history:history.map(({rules,...meta})=>({...meta,rule_count:rules.length}))}
}

// Only read the published JSONB subtree on public endpoints. Never expose staff
// labels, history, notes or unvalidated fields from a historical document.
export async function publishedRules(db:TrackingDatabase) {
  const {rows:[row]} = await db.query<{snapshot:TrackingRulesDocument['published']}>(
    "SELECT payload->'published' AS snapshot FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL AND payload->>'schema_version'='1'",[key])
  const snapshot = row?.snapshot
  const empty = {rules_version:0,rules:[] as PublishedTrackingRule[]}
  if (!snapshot || !Number.isSafeInteger(snapshot.version) || snapshot.version<1) return empty
  const {rules,errors} = validateRules(snapshot.rules)
  if (errors.length) return empty
  return {rules_version:snapshot.version,rules:rules.filter(r=>r.enabled)
    .map<PublishedTrackingRule>(({id,scope,trigger,emit})=>({id,enabled:true,scope,trigger,emit}))}
}

type Change = (doc:TrackingRulesDocument,now:string)=>TrackingRulesDocument
async function write(actor:string,expected:unknown,action:'draft'|'publish'|'rollback',change:Change) {
  if (!actor || (expected!==undefined && (typeof expected!=='string' || !/^[a-f0-9]{64}$/.test(expected))))
    throw new TrackingInputError()
  const result = await withContentLocks([key],async (client:PoolClient)=>{
    const before = await getRulesDocument(client)
    if (expected!==undefined && expected!==before.revision) throw new RuleConflict(before.revision)
    const next = change(before.document,new Date().toISOString())
    // Hash the database representation so JSONB key ordering cannot cause a false conflict.
    const stored = await upsertContent(client,key,next)
    const after = versioned(stored.payload as TrackingRulesDocument)
    const audit = ({revision,document}:typeof before)=>({revision,draft:document.draft.version,
      published:document.published?.version ?? null})
    await managementAudit(client,actor,key,audit(before),{...audit(after),action})
    return rulesSummary(after)
  })
  if (action!=='draft') revalidateTrackingConfig()
  return result
}

export function saveDraftRules(actor:string,raw:unknown) {
  const input = trackingObject(raw,['expected_revision','rules','upsert','remove'])
  if (typeof input.expected_revision!=='string' ||
      [input.rules,input.upsert,input.remove].filter(v=>v!==undefined).length!==1) throw new TrackingInputError()
  return write(actor,input.expected_revision,'draft',(doc,updated_at)=>{
    const previous = doc.draft.rules
    let rules:TrackingRule[]
    if (input.upsert!==undefined) {
      const [rule] = checked([input.upsert])
      rules = checked(previous.some(r=>r.id===rule.id)
        ? previous.map(r=>r.id===rule.id ? rule : r) : [...previous,rule])
    } else if (input.remove!==undefined) {
      if (!previous.some(r=>r.id===input.remove)) throw new TrackingInputError('Unknown rule')
      rules = checked(previous.filter(r=>r.id!==input.remove))
    } else rules = checked(input.rules)
    return {...doc,draft:{rules,version:doc.draft.version+1,updated_at,updated_by:actor}}
  })
}

// A rollback is a new publication with a monotonic version. The latest
// snapshot is history[0], so the default rollback restores history[1].
function release(doc:TrackingRulesDocument,rules:TrackingRule[],actor:string,now:string,note?:string):TrackingRulesDocument {
  const published = {version:(doc.published?.version ?? 0)+1,published_at:now,published_by:actor,
    ...(note && {note}),rules:checked(rules)}
  return {...doc,published,history:[published,...doc.history].slice(0,20)}
}
export function publishRules(actor:string,raw:unknown) {
  const input = trackingObject(raw,['confirm_production','note','expected_revision'])
  if (input.confirm_production!==true) throw new TrackingInputError('Confirmation required')
  const note = input.note===undefined ? undefined : trackingText(input.note,512)
  return write(actor,input.expected_revision,'publish',(doc,now)=>release(doc,doc.draft.rules,actor,now,note))
}
export function rollbackRules(actor:string,raw:unknown) {
  const input = trackingObject(raw,['confirm_production','target_version','restore_draft','expected_revision'])
  if (input.confirm_production!==true || (input.restore_draft!==undefined && typeof input.restore_draft!=='boolean'))
    throw new TrackingInputError()
  const target = input.target_version===undefined ? undefined : trackingInteger(input.target_version,1,Number.MAX_SAFE_INTEGER)
  return write(actor,input.expected_revision,'rollback',(doc,now)=>{
    const old = target===undefined ? doc.history[1] : doc.history.find(h=>h.version===target)
    if (!old || old.version===doc.published?.version) throw new TrackingInputError('Unavailable version')
    const next = release(doc,old.rules,actor,now,'Rollback to v'+old.version)
    if (input.restore_draft) next.draft = {version:doc.draft.version+1,updated_at:now,updated_by:actor,rules:next.published!.rules}
    return next
  })
}

function simulatedQuery(value:unknown):TrackingRuleQuery {
  if (value===undefined) return {}
  const data = trackingObject(value,TRACKING_AD_KEYS)
  if (Object.values(data).some(v=>typeof v!=='string')) throw new TrackingInputError('Invalid query')
  return data
}
export function previewRules(input:unknown,url:string,query?:unknown) {
  const rules = checked(input)
  const context = trackingRuleContext(url,simulatedQuery(query))
  const matched:Array<{rule:TrackingRule;event:TrackingRule['emit'] & {rule_id:string}}> = []
  const unmatched:Array<{rule_id:string;reason:string}> = []
  for (const rule of rules) {
    const reason = trackingRuleMismatch(rule,context)
    if (reason) unmatched.push({rule_id:rule.id,reason})
    else matched.push({rule,event:{...rule.emit,rule_id:rule.id,params:trackingRuleParams(rule,context)}})
  }
  return {path:context.path,surface:context.surface,matched,unmatched}
}

export async function recordRuleEvent(db:TrackingDatabase,raw:unknown,origin:string) {
  const input = raw as Record<string,unknown>
  if (typeof input.page_url!=='string' || !input.page_url.startsWith(origin+'/')) throw new TrackingInputError()
  const query = simulatedQuery(input.query)
  const context = trackingRuleContext(input.page_url,query)
  const params = new URL(input.page_url).searchParams
  for (const key of TRACKING_AD_KEYS) {
    if (query[key]!==undefined && params.has(key) && (query[key]!==params.get(key) || params.getAll(key).length>1))
      throw new TrackingInputError('Conflicting query')
  }
  const {rules,rules_version} = await publishedRules(db)
  const rule = rules.find(r=>r.id===input.rule_id)
  if (!rule || trackingRuleMismatch(rule,context)) throw new TrackingInputError()
  const event = parseStoreTrackingRuleEvent(input,rule,trackingRuleParams(rule,context))
  // A first-party receipt is terminal. Never enqueue it for adapter fan-out or
  // associate client IPs, user agents, raw URLs or customer profiles.
  const payload = {...event,rules_version,page_url:origin+context.path,items:[],attribution:{},metadata:{rule_id:rule.id},
    order_type:null,payment_stage:null,currency:null,value_cents:null}
  const {rows} = await db.query(`INSERT INTO d4u_tracking_outbox_event
    (id,event_id,event_name,source,entity_type,entity_id,payload_json,status,next_retry_at,dispatched_at)
    VALUES ($1,$2,$3,'web','session',$2,$4,'sent',NULL,now())
    ON CONFLICT (event_id) DO NOTHING RETURNING id`,[randomUUID(),event.event_id,event.event_name,JSON.stringify(payload)])
  return {event_id:event.event_id,queued:rows.length===1}
}

export async function auditTrackingRules(db:TrackingDatabase,hours=24) {
  const {document:{published}} = await getRulesDocument(db)
  const {rules,errors,warnings} = validateRules(published?.rules ?? [],publicChannels(await channelRows(db)))
  const {rows:[stats]} = await db.query(`WITH events AS (
    SELECT id,payload_json->>'rule_id' AS rule_id,event_name,created_at FROM d4u_tracking_outbox_event
    WHERE created_at>=now()-$1::int*interval '1 hour'
  ), attempts AS (
    SELECT outbox_event_id,adapter,mode,status FROM d4u_tracking_delivery_log
    WHERE created_at>=now()-$1::int*interval '1 hour'
  ), counts AS (
    SELECT count(*)::int AS total,
      count(*) FILTER (WHERE status='sent')::int AS sent,
      count(*) FILTER (WHERE status IN ('failed','partial_failed'))::int AS failed
    FROM attempts WHERE status IN ('sent','failed','partial_failed')
  ) SELECT counts.*,sent::float/nullif(total,0) AS success_rate,failed::float/nullif(total,0) AS failure_rate,
    (SELECT count(*)::int FROM events) AS outbox,
    (SELECT count(*)::int FROM events e WHERE rule_id IS NULL AND created_at<now()-interval '5 minutes'
      AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.outbox_event_id=e.id)) AS missing_deliveries,
    (SELECT coalesce(sum(n-1),0)::int FROM (SELECT count(*) n FROM attempts WHERE status='sent'
      GROUP BY outbox_event_id,adapter,mode HAVING count(*)>1) duplicates) AS duplicates,
    (SELECT coalesce(json_agg(DISTINCT jsonb_build_array(rule_id,event_name)), '[]') FROM events
      WHERE rule_id IS NOT NULL) AS received
    FROM counts`,[trackingInteger(hours,1,720)])
  if (stats.failed) warnings.push({code:'DELIVERY_FAILURES'})
  if (stats.duplicates) warnings.push({code:'DUPLICATE_DELIVERIES'})
  if (stats.missing_deliveries) warnings.push({code:'MISSING_DELIVERIES'})
  const {received,...metrics} = stats
  for (const rule of rules) if (rule.enabled && rule.emit.targets.includes('first_party') &&
      !received.some(([id,name]:string[])=>id===rule.id && name===rule.emit.event_name))
    warnings.push({code:'NO_FIRST_PARTY_EVENTS',rule_id:rule.id})
  return {hours,rules_version:published?.version ?? 0,errors,warnings,metrics}
}
