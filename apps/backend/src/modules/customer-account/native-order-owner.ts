import type { Connection } from '../customization/store'
import { mailboxWhitespace } from './flow-customer-candidates'

// Absence of a usable root is not authorization. Only an unclaimed, unique
// registered account can use native ownership. Email is a veto, never a grant.
const normalized = (field:string) => `lower(btrim(${field},'${mailboxWhitespace}'))`
const email = normalized('c.email')
const unclaimed = `c.deleted_at IS NULL AND c.has_account AND nullif(btrim(c.id),'') IS NOT NULL
  AND ${email} LIKE '%@%' AND c.metadata->>'source' IS DISTINCT FROM 'flow_import'
  AND NOT EXISTS (SELECT 1 FROM public.customer b WHERE b.deleted_at IS NULL AND b.id<>c.id
    AND ${normalized('b.email')}=${email})
  AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_profile p WHERE p.primary_medusa_customer_id=c.id)
  AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity i
    WHERE i.medusa_customer_id=c.id OR i.email_normalized=${email})
  AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_email e
    WHERE e.linked_customer_id=c.id OR e.email_normalized=${email})
  AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_order_staging f
    WHERE f.flow_email_normalized=${email} AND f.audit_bucket='C1_MULTI_CUS')
  AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_auth_identity a WHERE a.deleted_at IS NULL
    AND ((a.email_normalized=${email} AND a.customer_id IS DISTINCT FROM c.id)
      OR (a.customer_id=c.id AND (NOT a.email_verified OR a.email_normalized IS DISTINCT FROM ${email}))))
  AND NOT EXISTS (SELECT 1 FROM public.provider_identity p LEFT JOIN public.auth_identity a
    ON a.id=p.auth_identity_id AND a.deleted_at IS NULL WHERE p.deleted_at IS NULL
      AND p.provider='customer-emailpass' AND ${normalized('p.entity_id')}=${email}
      AND a.app_metadata->>'customer_id' IS DISTINCT FROM c.id)`

export async function cleanNativeCustomer(db:Connection,id:string,mailbox:string) {
  const {rows}=await db.query(`SELECT 1 FROM public.customer c
    WHERE c.id=$1 AND ${email}=$2 AND ${unclaimed}`,[id,mailbox.trim().toLowerCase()])
  return rows.length===1
}

export const nativeWebsiteOrder = `o.origin='website_checkout' AND o.medusa_order_id IS NOT NULL
  AND n.id=o.medusa_order_id AND n.deleted_at IS NULL AND NOT n.is_draft_order AND n.status<>'draft'
  AND n.metadata->>'is_invoice' IS DISTINCT FROM 'true'`

// This key is an internal grouping handle only. It is never written to a
// customer profile or to d4u_order.customer_no. Hex preserves case in admin search.
export const nativeProgressJoin = `LEFT JOIN LATERAL (
  SELECT c.id,${email} email,'WEB_'||upper(encode(convert_to(c.id,'UTF8'),'hex')) owner_key
  FROM public."order" n JOIN public.customer c ON c.id=n.customer_id
  WHERE o.customer_no IS NULL AND o.status='active' AND NOT o.is_test AND o.deleted_at IS NULL
    AND o.detail_json#>>'{classification,pending}' IS DISTINCT FROM 'true'
    AND ${nativeWebsiteOrder} AND ${unclaimed}
) native ON true`
