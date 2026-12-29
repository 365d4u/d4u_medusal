import {
  TRACKING_COMPONENT_REGISTRY, TRACKING_EVENTS, STORE_METADATA_KEYS, TRACKING_PARAM_PLACEHOLDERS,
  TRACKING_RESTRICTED_PATHS, TRACKING_TRIGGER_TYPES, TRACKING_RULE_TARGETS, TRACKING_AD_KEYS,
  trackingInteger, trackingObject, TrackingInputError,
} from '../../shared/contracts'
import { staffAuditIdentity } from '../staff-audit'
import { admin } from './admin-http'
import { aiActor } from './channel-http'
import { channelRows, publicChannels } from './channels'
import {
  auditTrackingRules, getRulesDocument, InvalidRules, previewRules, publishRules, rollbackRules,
  RuleConflict, rulesSummary, saveDraftRules, validateRules,
} from './rules'

export const schema = admin(async (_req,res)=>res.json({
  schema_version:1,standard_events:TRACKING_EVENTS,metadata_keys:STORE_METADATA_KEYS,
  trigger_types:TRACKING_TRIGGER_TYPES,restricted_paths:TRACKING_RESTRICTED_PATHS,
  components:TRACKING_COMPONENT_REGISTRY,placeholders:TRACKING_PARAM_PLACEHOLDERS,
  targets:TRACKING_RULE_TARGETS,query_keys:TRACKING_AD_KEYS,
}))

export const list = admin(async (_req,res,db)=>res.json(rulesSummary(await getRulesDocument(db))))

function mutation(change:typeof saveDraftRules) {
  return admin(async (req,res)=>{
    if (change!==saveDraftRules && aiActor(req)) return res.status(403).json({code:'AI_PRODUCTION_MODE_FORBIDDEN'})
    const actor = staffAuditIdentity(req).actor_open_id
    if (!actor) return res.status(403).json({code:'STAFF_OPEN_ID_REQUIRED'})
    try { return res.json(await change(actor,req.body)) }
    catch (error) {
      if (error instanceof RuleConflict) return res.status(409).json({
        code:'TRACKING_REVISION_CONFLICT',revision:error.revision,message:error.message,
      })
      if (error instanceof InvalidRules) return res.status(400).json({code:'INVALID_RULES',errors:error.errors,message:error.message})
      throw error
    }
  })
}
export const save = mutation(saveDraftRules)
export const publish = mutation(publishRules)
export const rollback = mutation(rollbackRules)

export const validate = admin(async (req,res,db)=>{
  const input = trackingObject(req.body ?? {},['rules'])
  const rules = input.rules===undefined ? (await getRulesDocument(db)).document.draft.rules : input.rules
  const {errors,warnings} = validateRules(rules,publicChannels(await channelRows(db)))
  return res.json({valid:!errors.length,errors,warnings})
})
export const preview = admin(async (req,res,db)=>{
  const input = trackingObject(req.body,['rules','path','url','query','ad_match',...TRACKING_AD_KEYS])
  const url = input.url ?? input.path
  if (typeof url!=='string') throw new TrackingInputError()
  const query = {...trackingObject(input.query ?? {},TRACKING_AD_KEYS),...trackingObject(input.ad_match ?? {},TRACKING_AD_KEYS)}
  for (const key of TRACKING_AD_KEYS) if (input[key]!==undefined) query[key] = input[key]
  const rules = input.rules===undefined ? (await getRulesDocument(db)).document.draft.rules : input.rules
  return res.json(previewRules(rules,url,query))
})
export const audit = admin(async (req,res,db)=>{
  const {hours} = trackingObject(req.query ?? {},['hours'])
  return res.json(await auditTrackingRules(db,trackingInteger(hours ?? 24,1,720)))
})
