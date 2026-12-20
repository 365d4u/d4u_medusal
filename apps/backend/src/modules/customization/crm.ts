import { isOrderCrmIdentifier, ORDER_CRM_FIELDS } from '../../shared/contracts'
import { reviewNotification } from '../../lib/notification-scan'
import { CustomizationError, newId, type Actor, type Connection, type CustomizationRuntime, type Row } from './store'

// Omit the entire optional route if a value or the owner is untrusted.
// The order and card retain their original internal audit records.
export function eventRouting(source:Row) {
  const fields=ORDER_CRM_FIELDS.filter(k=>source[k]!=null)
  if (source.untrusted || fields.some(k=>!isOrderCrmIdentifier(source[k]))) return null
  return Object.fromEntries(fields.map(k=>[k,source[k]]))
}

// Also protect stored pre-upgrade messages. Only modify the outgoing copy.
export async function safeRoutingPayload(db:Connection,payload:Row,eventId:string,target:string) {
  if (!payload || typeof payload!=='object' || eventRouting(payload)) return payload
  await reviewNotification(db,'order-event-routing',eventId,target,'UNTRUSTED_CRM_REMOVED')
  const copy={...payload}
  for (const field of ORDER_CRM_FIELDS) delete copy[field]
  return copy
}

function crmText(value: unknown) {
  if (value == null) return null
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[\x00-\x1f\x7f]/.test(value))
    throw new CustomizationError(400, 'INVALID_CRM_FIELD', 'Expected a CRM identifier of at most 200 characters')
  return value.trim()
}

export function crmAudit(body: Row, actor: Extract<Actor, { type: 'staff' }>) {
  return {
    crm_contact_id: crmText(body.crm_contact_id), crm_channel: crmText(body.crm_channel),
    crm_conversation_id: crmText(body.crm_conversation_id), crm_agent_id: crmText(actor.crm?.agent_id ?? body.crm_agent_id),
    source: actor.crm ? 'crm_inbox' : 'admin_workbench',
  }
}

// Required creator columns distinguish automated checkouts from staff actions.
export const selfServeIssuer = {
  creator: 'system:storefront_self_serve',
  audit: { source: 'storefront_self_serve', crm_contact_id: null, crm_channel: null, crm_conversation_id: null, crm_agent_id: null },
} as const

function mismatch(): never {
  throw new CustomizationError(409, 'CRM_CONTACT_CUSTOMER_MISMATCH', 'CRM contact belongs to a different customer')
}

export async function resolveCrmCustomer(rt: CustomizationRuntime, db: Connection, audit: ReturnType<typeof crmAudit>,
  input: { customer_email?: string; customer_id?: string }) {
  const linked = audit.crm_contact_id && (await db.query('SELECT customer_id FROM d4u_crm_contact_link WHERE crm_contact_id=$1 AND deleted_at IS NULL',
    [audit.crm_contact_id])).rows[0]
  if (!linked) return rt.acl.resolveOrEnsureCustomer(input)
  if (input.customer_id !== undefined && linked.customer_id !== input.customer_id) mismatch()
  const customer = await rt.acl.resolveOrEnsureCustomer({ customer_id: linked.customer_id })
  if (input.customer_email !== undefined && (typeof input.customer_email !== 'string' || customer.email.toLowerCase() !== input.customer_email.trim().toLowerCase())) mismatch()
  return customer
}

// The conflict predicate prevents a competing first writer from replacing a live binding.
export async function bindCrmCustomer(db: Connection, audit: ReturnType<typeof crmAudit>, customerId: string) {
  if (!audit.crm_contact_id) return
  const result = await db.query(`INSERT INTO d4u_crm_contact_link(id,crm_contact_id,customer_id,crm_channel,last_conversation_id)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT (crm_contact_id) WHERE deleted_at IS NULL DO UPDATE
    SET crm_channel=coalesce(EXCLUDED.crm_channel,d4u_crm_contact_link.crm_channel),
        last_conversation_id=coalesce(EXCLUDED.last_conversation_id,d4u_crm_contact_link.last_conversation_id), updated_at=now()
    WHERE d4u_crm_contact_link.customer_id=EXCLUDED.customer_id RETURNING customer_id`,
    [newId('cl'), audit.crm_contact_id, customerId, audit.crm_channel, audit.crm_conversation_id])
  if (!result.rows.length) mismatch()
}

export function crmCustomerFilter(parameter: number) {
  return 'customer_id=(SELECT customer_id FROM d4u_crm_contact_link WHERE deleted_at IS NULL AND crm_contact_id=$' + parameter + ')'
}
