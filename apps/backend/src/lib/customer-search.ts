import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { customerOrderAttribution } from '../adapters/order-center-query'
import type { Connection } from '../modules/customization/store'
import { database } from '../modules/payment-shared/security'
import type { CustomerSearchItem, CustomerSearchResponse } from '../shared/contracts/customer-tools'
import { allowsStaffRequest, currentStaffGrant, previewPermissions, type StaffGrant } from './staff-access'

class SearchError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code) }
}

function invalid(): never {
  throw new SearchError(400, 'INVALID_CUSTOMER_QUERY')
}

function integer(value: unknown, fallback: number) {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || !/^-?\d+$/.test(value) || !Number.isSafeInteger(Number(value))) invalid()
  return Number(value)
}

const contains = (word: string) => '%' + word.replace(/[!%_]/g, '!$&') + '%'

export async function searchCustomers(db: Connection, grant: StaffGrant | null,
  query: Record<string, unknown>): Promise<CustomerSearchResponse> {
  if (!allowsStaffRequest(grant, 'GET', '/admin/customer-tools/search'))
    throw new SearchError(403, 'CUSTOMER_ACCESS_DENIED')
  if (Object.keys(query).some(key => !['q','limit','offset'].includes(key))) invalid()
  const raw = query.q ?? ''
  if (typeof raw !== 'string' || raw.length > 254 || /[\x00-\x08\x0a-\x1f\x7f]/.test(raw)) invalid()
  const q = raw.trim().replace(/\s+/g, ' ')
  const limit = Math.min(50, Math.max(1, integer(query.limit, 20)))
  const offset = integer(query.offset, 0)
  if (offset < 0 || offset > 2147483647) invalid()

  const permissions = previewPermissions(grant)
  const kinds = permissions.authorized_order_kinds
  const params: unknown[] = [kinds, q, limit, offset]
  const orderNo = /^(?:#(\d+)|INV-(\d+)|CO[_-]([a-z0-9][a-z0-9_-]*))$/i.exec(q)
  let filter = 'TRUE'
  if (orderNo) {
    if (!kinds.length) throw new SearchError(403, 'ORDER_ACCESS_DENIED')
    const [, displayId, invoice, custom] = orderNo
    const condition = displayId ? 'v.display_id=$5' : invoice ? 'v.order_no=$5' : 'lower(v.custom_number)=ANY($5::text[])'
    params.push(displayId ?? (invoice ? 'INV-' + invoice : ['co_' + custom.toLowerCase(), 'co-' + custom.toLowerCase()]))
    filter = `EXISTS (SELECT 1 FROM visible v WHERE v.customer_id=c.id AND ${condition})`
  } else if (q) {
    const words = q.split(' ')
    if (words.length > 16) invalid()
    const digits = /^\+?[\d() -]+$/.test(q) ? q.replace(/\D/g, '') : ''
    params.push(words.map(contains), contains(q.replace(/ /g,'')), digits)
    // Do not let a short string of digits become a fuzzy phone-number probe.
    // Compare the shorter complete number as a suffix only for 7+ digits.
    filter = `NOT EXISTS (
      SELECT 1 FROM unnest($5::text[]) AS term(pattern)
      WHERE NOT (coalesce(c.email,'') ILIKE pattern ESCAPE '!'
        OR coalesce(c.company_name,'') ILIKE pattern ESCAPE '!'
        OR coalesce(c.first_name,'') ILIKE pattern ESCAPE '!'
        OR coalesce(c.last_name,'') ILIKE pattern ESCAPE '!')
    ) OR regexp_replace(concat(c.first_name,c.last_name),'[[:space:]]','','g') ILIKE $6 ESCAPE '!'
      OR regexp_replace(concat(c.last_name,c.first_name),'[[:space:]]','','g') ILIKE $6 ESCAPE '!'
      OR ($7::text<>'' AND (digits=$7 OR (length($7)>=7 AND length(digits)>=7
        AND (right(digits,length($7))=$7 OR right($7,length(digits))=digits))))`
  }

  // Keep the count even when offset is past the final page. Never touch order
  // tables for staff without orders access. No customer-to-order email joins.
  const visible = kinds.length ? customerOrderAttribution : 'SELECT NULL::text AS customer_id,NULL::text AS id WHERE false'
  const sql = `WITH visible AS NOT MATERIALIZED (${visible}),
    matched AS (
      SELECT c.id,c.email,c.first_name,c.last_name,c.company_name,c.phone,c.has_account,c.created_at,c.updated_at,
        coalesce(lower(trim(c.email))=lower($2),false) AS exact_email
      FROM customer c
      CROSS JOIN LATERAL (SELECT regexp_replace(c.phone,'[^0-9]','','g') AS digits) phone_digits
      WHERE c.deleted_at IS NULL AND (${filter})
    ), page AS (
      SELECT * FROM matched ORDER BY exact_email DESC,created_at DESC,id LIMIT $3 OFFSET $4
    ), counts AS (
      SELECT v.customer_id,count(DISTINCT v.id)::int AS n FROM visible v
      JOIN page p ON p.id=v.customer_id GROUP BY v.customer_id
    )
    SELECT totals.total,p.*,CASE WHEN cardinality($1::text[])>0 THEN coalesce(counts.n,0) END AS order_count
    FROM (SELECT count(*)::int AS total FROM matched) totals LEFT JOIN page p ON true
    LEFT JOIN counts ON counts.customer_id=p.id ORDER BY p.exact_email DESC,p.created_at DESC,p.id`
  type Row = Omit<CustomerSearchItem, 'created_at' | 'updated_at'> & {
    created_at: Date; updated_at: Date; total: number; exact_email: boolean
  }
  const { rows } = await db.query<Row>(sql, params)
  const customers = rows.filter(row => row.id).map(({ total, exact_email, created_at, updated_at, ...item }) => ({
    ...item, created_at: created_at.toISOString(), updated_at: updated_at.toISOString(),
  }))
  return { customers, count: rows[0].total, limit, offset,
    can_preview_orders: kinds.length > 0, ...permissions }
}

export async function customerSearch(req: AuthenticatedMedusaRequest & { staff_grant?: StaffGrant }, res: MedusaResponse) {
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  try {
    if (req.auth_context?.actor_type !== 'user' || !req.auth_context.actor_id)
      throw new SearchError(403, 'CUSTOMER_ACCESS_DENIED')
    const grant = req.staff_grant ?? await currentStaffGrant(req.auth_context.actor_id)
    res.json(await searchCustomers(database(process.env.DATABASE_URL!), grant, req.query))
  } catch (error) {
    if (error instanceof SearchError) return res.status(error.status).json({ code: error.code })
    res.status(503).json({ code: 'CUSTOMER_SEARCH_UNAVAILABLE' })
  }
}
