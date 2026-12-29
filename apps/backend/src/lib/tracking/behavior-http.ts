import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import type TrackingService from '../../modules/tracking/service'
import { parseInquirySummaryResponse, inquiryPath, parseInquirySummaryQuery, parseSiteBehaviorIngestRequest } from '../../shared/contracts/inquiry-tracking'
import { admin } from './admin-http'
import { insertBehavior, settings } from './behavior'
import { inquirySummary, SummaryLimit } from './inquiry-summary'

function allowedSite(req:MedusaRequest) {
  if (req.headers['x-d4u-preview-mode']!==undefined || req.headers.dnt==='1' ||
      req.headers['sec-gpc']==='1' || process.env.D4U_INQUIRY_DISABLED==='true') return false
  const origin = process.env.ANALYTICS_STOREFRONT_ORIGIN || process.env.STOREFRONT_URL
  if (!origin) return false
  try {
    const expected = new URL(origin).origin
    if (req.headers.origin && req.headers.origin!==expected) return false
    if (req.headers.referer) {
      const ref = new URL(req.headers.referer)
      if (ref.origin!==expected) return false
      inquiryPath(ref.pathname)
    }
    return true
  } catch { return false }
}

export async function storeBehavior(req:MedusaRequest,res:MedusaResponse) {
  if (!allowedSite(req)) return res.status(202).json({ignored:true})
  let events
  try { events = parseSiteBehaviorIngestRequest(req.body) }
  catch { return res.status(400).json({code:'INVALID_BEHAVIOR'}) }
  if (events.some(e=>e.environment!==process.env.BUSINESS_ENVIRONMENT))
    return res.status(403).json({code:'FORBIDDEN'})
  try {
    await insertBehavior(req.scope.resolve<TrackingService>('tracking').db,events,settings())
    return res.status(202).json({accepted:events.length})
  } catch { return res.status(503).json({code:'BEHAVIOR_UNAVAILABLE'}) }
}

export const summary = admin(async (req,res,db)=>{
  let query
  try {
    // Check raw keys too. Express may otherwise discard or reshape unknown filters.
    const raw = new URLSearchParams(req.originalUrl.split('?').slice(1).join('?'))
    const filters:Record<string,string|string[]> = Object.create(null)
    for (const [key,value] of raw) {
      if (key==='ads[]' || key==='ads') {
        const previous = filters.ads
        filters.ads = [...(Array.isArray(previous) ? previous:[]),...value.split(',')]
      } else {
        if (key in filters) throw Error()
        filters[key]=value
      }
    }
    query = parseInquirySummaryQuery(raw.size ? filters : req.query)
  } catch { return res.status(400).json({code:'UNSUPPORTED_FILTER'}) }
  if (query.environment!==process.env.BUSINESS_ENVIRONMENT) return res.status(403).json({code:'FORBIDDEN'})
  try { return res.json(parseInquirySummaryResponse(await inquirySummary(db,query,settings()))) }
  catch (error) {
    return error instanceof SummaryLimit ? res.status(400).json({code:'SUMMARY_LIMIT'})
      : res.status(503).json({code:'SUMMARY_UNAVAILABLE'})
  }
})
