import { hasCustomerMaster } from '../../modules/customer-account/customer-root'
import { matchesCrmOwner } from '../../modules/customer-account/chat-owner'
import { attribution, enqueue, snapshot, storeLastTouch, type TrackingDatabase } from '../../modules/tracking/service'
import { CONTACT_CHANNELS, parseAttributionTouch, TOUCH_LIMITS, trackingId, TrackingInputError,
  type AttributionTouch, type CrmInquiryAttribution, type CrmInquiryWebhook } from '../../shared/contracts'

function excluded(page?:string|null) {
  if (!page) return false
  try {
    const path = decodeURIComponent(new URL(page,'https://store.invalid').pathname)
    return /^\/+sms-consent(?:\/|$)/i.test(path)
  } catch { throw new TrackingInputError('Invalid page') }
}

function cleanTouch(raw:Record<string,unknown>) {
  const touch = parseAttributionTouch(raw)
  for (const [field,text] of Object.entries(touch)) {
    if (!text) continue
    // Numeric ad IDs and cookie timestamps are expected. Contact details in
    // free text, URL paths or opaque browser match fields are not.
    const page = field==='landing_page' || field==='referrer'
    const value = page ? decodeURIComponent(text) : text
    if (/@|%40|\+\d(?:[ .()-]*\d){7,14}\b/i.test(value) ||
        ((page || ['utm_source','utm_medium','utm_campaign','utm_term','fbp','epik','ttp'].includes(field)) &&
          /(?:^|[ /])\d(?:[ ()-]*\d){7,14}(?:$|[ /])/.test(value)))
      throw new TrackingInputError('Invalid attribution')
  }
  return touch
}

function incoming(input?:CrmInquiryAttribution) {
  if (!input) return {}
  if (excluded(input.landingPage)) return {excluded:true}
  const {anonymousId,...fields} = input
  const touch = cleanTouch(Object.fromEntries(Object.entries(fields).map(([key,value])=>
    [key.replace(/[A-Z]/g,c=>'_'+c.toLowerCase()),value])))
  return {anonymous:anonymousId ? trackingId(anonymousId) : undefined,
    touch:Object.keys(touch).some(k=>k!=='captured_at') ? touch : undefined}
}

// Re-allowlist stored touches. Never copy device hints or arbitrary JSONB into
// the CRM event. A click must retain the time of its own observation.
function combine(saved?:AttributionTouch|null, next?:AttributionTouch) {
  if (!saved) return next
  const base = cleanTouch(Object.fromEntries(Object.entries(saved).filter(([k])=>Object.hasOwn(TOUCH_LIMITS,k))))
  if (!next) return base
  const {fbc,fbclid,captured_at,...rest} = base
  const merged = storeLastTouch(next,{last_touch:base})
  if (next.fbclid || next.fbc) return {...rest,...merged}
  return {...base,...merged,...(fbclid && !merged?.fbc && {captured_at})}
}

// Require an unambiguous, active account AND verification of this mailbox.
// A customer.phone value alone provides no proof of phone ownership.
export async function verifiedInquiryEmail(db:TrackingDatabase, id:string, crmId:string) {
  if (!await hasCustomerMaster(db)) return
  const {rows} = await db.query<{email:string}>(`SELECT i.email_normalized AS email
    FROM public.d4u_customer_identity i
    WHERE i.medusa_customer_id=$1 AND i.status='active' AND i.verified_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_auth_identity a WHERE a.deleted_at IS NULL
        AND ((a.customer_id=$1 AND (NOT a.email_verified OR a.email_normalized<>i.email_normalized))
          OR (a.customer_id<>$1 AND a.email_normalized=i.email_normalized)))`,[id])
  if (rows.length===1 && await matchesCrmOwner(db,{id,email:rows[0].email},crmId)) return rows[0].email
}

export async function enqueueCrmInquiry(db:TrackingDatabase, body:CrmInquiryWebhook) {
  const last = incoming(body.attribution), first = incoming(body.firstTouchAttribution)
  const ignored = {ok:true,ignored:true,reason:'sms_consent_excluded'}
  const anonymous = last.anonymous ?? first.anonymous
  if ((last.excluded || first.excluded) && !anonymous && !last.touch && !first.touch) return ignored

  const id = body.medusaCustomerId && trackingId(body.medusaCustomerId)
  const customer = id && await verifiedInquiryEmail(db,id,body.crmCustomerId) ? id : undefined
  const record = first.excluded || last.excluded ? undefined : customer ? await attribution(db,'customer',customer) :
    anonymous ? await attribution(db,'session',anonymous) : undefined
  // Do not inherit a different customer's browser or resurrect excluded clicks
  // through the denormalized columns in snapshot().
  const owned = record && (!record.customer_id || record.customer_id===customer) &&
    (!record.crm_contact_id || record.crm_contact_id===body.crmCustomerId) ? record : undefined
  const skipFirst = excluded(owned?.first_touch_json?.landing_page)
  const skipLast = excluded(owned?.last_touch_json?.landing_page)
  const saved = skipFirst || skipLast ? {
    first_touch:skipFirst ? undefined : owned?.first_touch_json,
    last_touch:skipLast ? undefined : owned?.last_touch_json,
  } : snapshot(owned)
  const first_touch = combine(saved.first_touch,first.touch)
  const last_touch = combine(saved.last_touch,last.touch)
  const anonymous_id = anonymous ?? (saved.anonymous_id ? trackingId(saved.anonymous_id) : undefined)
  if ((skipFirst || skipLast) && !anonymous_id && !first_touch && !last_touch) return ignored

  const value = body.valueCents && body.valueCents>0 ? body.valueCents : null
  const channel = CONTACT_CHANNELS.find(c=>c===body.channel)
  const external = 'crm:'+body.workspaceId+':'+body.crmCustomerId
  const queued = await enqueue(db,customer ? {entity_type:'customer',entity_id:customer,customer_id:customer} :
    {entity_type:'session',entity_id:anonymous_id || external},{
    event_id:body.dedupKey,event_time:body.occurredAt,source:'server',
    event_name:body.eventType==='inquiry.contacted' ? 'crm_inquiry_contacted' : 'crm_inquiry_qualified',
    crm_customer_id:body.crmCustomerId,external_id:external,
    order_type:null,payment_stage:null,items:[],value_cents:value,currency:value ? body.currency?.toUpperCase() ?? 'USD' : null,
    attribution:{anonymous_id,first_touch,last_touch},
    metadata:{...(channel && {channel}),...(body.qualificationSource && {qualification_source:body.qualificationSource})},
  })
  return queued ? {ok:true} : {ok:true,deduplicated:true}
}
