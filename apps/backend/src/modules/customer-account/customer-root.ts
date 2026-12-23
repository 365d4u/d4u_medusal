import type { Connection } from '../customization/store'
import { mailboxWhitespace } from './flow-customer-candidates'

export interface CustomerRoot {
  root_customer_no: string
  all_customer_nos: string[]
  active_emails: string[]
  active_medusa_customer_ids: string[]
  version: number
}

export async function hasCustomerMaster(db: Connection) {
  const { rows: [row] } = await db.query(`SELECT to_regclass('public.d4u_customer_identity') IS NOT NULL AS ready`)
  return row?.ready === true
}

// A profile lookup is for internal use only. Mailbox callers must also
// establish ownership through account authentication or the preview guard.
type Lookup = { customer_no: string } | { email: string, medusa_customer_id?: string } | { medusa_customer_id: string }
const allowed = `i.status='active'
  AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity deny
    WHERE deny.email_normalized=i.email_normalized AND deny.status IN ('conflict','revoked'))
  AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_email e
    WHERE e.email_normalized=i.email_normalized AND e.email_status<>'active')`

// Traverse upwards first, then walk all branches from that root. A cycle,
// missing node, excessive depth or frozen parent cannot yield an active root.
export async function resolveRootCustomer(db: Connection, lookup: Lookup): Promise<CustomerRoot | null> {
  if (!await hasCustomerMaster(db)) return null
  const no = 'customer_no' in lookup ? lookup.customer_no : null
  const email = 'email' in lookup ? lookup.email.trim().toLowerCase() : null
  const id = 'medusa_customer_id' in lookup ? lookup.medusa_customer_id : null
  const { rows: [root] } = await db.query<CustomerRoot>(`WITH RECURSIVE seed AS (
    SELECT $1::text AS customer_no WHERE $1 IS NOT NULL
    UNION ALL
    SELECT i.customer_no FROM public.d4u_customer_identity i
    WHERE $1 IS NULL AND i.status='active'
      AND (($2::text IS NOT NULL AND i.email_normalized=$2 AND
        ($3::text IS NULL OR i.medusa_customer_id IS NULL OR i.medusa_customer_id=$3))
        OR ($2 IS NULL AND i.medusa_customer_id=$3))
      AND ($3 IS NULL OR (
        NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity other
          WHERE other.medusa_customer_id=$3 AND other.status='active' AND other.id<>i.id)
        AND EXISTS (SELECT 1 FROM public.customer c WHERE c.id=$3 AND c.deleted_at IS NULL AND c.has_account
          AND lower(btrim(c.email,$4))=i.email_normalized)
        AND NOT EXISTS (SELECT 1 FROM public.customer c WHERE c.id<>$3 AND c.deleted_at IS NULL
          AND lower(btrim(c.email,$4))=i.email_normalized)))
    ), ancestors AS (
      SELECT p.customer_no,p.merged_into_customer_no,p.status,p.version,ARRAY[p.customer_no] AS visited
      FROM public.d4u_customer_profile p JOIN seed USING(customer_no)
      UNION ALL
      SELECT p.customer_no,p.merged_into_customer_no,p.status,p.version,a.visited||p.customer_no
      FROM ancestors a JOIN public.d4u_customer_profile p ON p.customer_no=a.merged_into_customer_no
      WHERE cardinality(a.visited)<64 AND NOT p.customer_no=ANY(a.visited)
    ), root AS (SELECT customer_no,version FROM ancestors WHERE status='active'),
    family AS (
      SELECT customer_no,1 AS depth FROM root
      UNION ALL
      SELECT p.customer_no,f.depth+1 FROM family f JOIN public.d4u_customer_profile p
        ON p.merged_into_customer_no=f.customer_no WHERE f.depth<64
    ), members AS (
      SELECT i.email_normalized,i.medusa_customer_id FROM public.d4u_customer_identity i
      JOIN family USING(customer_no) WHERE ${allowed}
        AND NOT EXISTS (SELECT 1 FROM public.d4u_flow_customer_email e
          LEFT JOIN public.d4u_flow_customer_staging s ON s.flow_cus_id=e.flow_cus_id
          WHERE e.email_normalized=i.email_normalized AND e.email_status='active'
            AND (e.flow_cus_id NOT IN (SELECT customer_no FROM family)
              OR (e.crm_id IS NOT NULL AND e.crm_id IS DISTINCT FROM s.crm_id)))
    )
    SELECT customer_no AS root_customer_no,version,
      ARRAY(SELECT customer_no FROM family ORDER BY customer_no) AS all_customer_nos,
      ARRAY(SELECT email_normalized FROM members ORDER BY email_normalized) AS active_emails,
      ARRAY(SELECT medusa_customer_id FROM members WHERE medusa_customer_id IS NOT NULL
        ORDER BY medusa_customer_id) AS active_medusa_customer_ids FROM root
    WHERE $1 IS NOT NULL OR EXISTS (SELECT 1 FROM members
      WHERE CASE WHEN $2 IS NULL THEN medusa_customer_id=$3 ELSE email_normalized=$2 END)`,
    [no,email,id,mailboxWhitespace])
  return root ?? null
}

// Probe each legacy partial index separately. A manual grant may collide
// with another active row without having been tagged by the importer.
function deniedLegacyMailbox(key:string) {
  return `EXISTS (SELECT 1 FROM public.d4u_flow_customer_email e
      WHERE e.email_normalized=${key} AND e.email_status<>'active')
    OR EXISTS (SELECT 1 FROM public.d4u_flow_customer_email e
      WHERE e.email_normalized=${key} AND e.email_status='active' OFFSET 1)`
}

// undefined means the mailbox is still served by the legacy directory.
// null is an explicit denial and must never fall through to direct Flow.
export async function customerOrderAccess(db: Connection, id: string, email: string | null) {
  if (!await hasCustomerMaster(db)) return undefined
  const { rows } = await db.query(`SELECT 1 FROM public.d4u_customer_identity
    WHERE email_normalized=$1 OR medusa_customer_id=$2 LIMIT 1`, [email,id])
  if (!rows.length) {
    if (email && (await db.query(`SELECT 1 WHERE ${deniedLegacyMailbox('$1')}`,[email])).rows.length) return null
    return undefined
  }
  return email ? resolveRootCustomer(db, { email, medusa_customer_id:id }) : null
}

export async function hasFormalDecision(db:Connection,id:string) {
  if (!await hasCustomerMaster(db)) return false
  const {rows} = await db.query(`SELECT 1 FROM public.customer c WHERE c.id=$1 AND c.deleted_at IS NULL
    AND (EXISTS (SELECT 1 FROM public.d4u_customer_identity i
        WHERE i.medusa_customer_id=c.id OR i.email_normalized=lower(btrim(c.email,$2)))
      OR ${deniedLegacyMailbox('lower(btrim(c.email,$2))')})`,[id,mailboxWhitespace])
  return rows.length>0
}

/**
 * Resolves the exact set of customer_no values belonging to a customer profile for
 * d4u_order counting and filtering. Matches `listCustomerProfiles` order_count CTE:
 * - Non-merged profiles (`active`, `hold`): includes self + all recursively merged descendants.
 * - Merged profiles (`merged`): includes self only (their orders are already aggregated on the root).
 * - Unknown profiles: returns empty array.
 */
export async function resolveCustomerProfileOrderNos(db:Connection,customerNo:string): Promise<string[]> {
  const normalized = customerNo.trim().toUpperCase()
  if (!normalized) return []
  const { rows: [row] } = await db.query<{ member_nos: string[] | null }>(`
    WITH RECURSIVE target AS (
      SELECT customer_no, status FROM public.d4u_customer_profile WHERE customer_no = $1
    ),
    family AS (
      SELECT customer_no AS member_no, (status <> 'merged') AS expand, ARRAY[customer_no] AS visited
      FROM target
      UNION ALL
      SELECT child.customer_no, f.expand, f.visited || child.customer_no
      FROM family f
      JOIN public.d4u_customer_profile child ON child.merged_into_customer_no = f.member_no
      WHERE f.expand AND cardinality(f.visited) < 64 AND NOT child.customer_no = ANY(f.visited)
    )
    SELECT ARRAY(SELECT member_no FROM family ORDER BY member_no) AS member_nos`, [normalized])
  return Array.isArray(row?.member_nos) ? row.member_nos : []
}
