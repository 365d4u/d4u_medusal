// Standalone CLI for safe historical customer_address backfill.
// Default mode is read-only --dry-run (0 DB writes). Pass --apply explicitly to write.
import { randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import { Client } from 'pg'
import type { Connection } from '../modules/customization/store'
import { businessEnvironment } from '../modules/payment-shared/environment'
import {
  accountAddressDedupKey,
  accountInput,
  isSupportedAccountCountryCode,
  parseAndNormalizePaymentPhone,
  validatePaymentAddressLine1,
  validatePaymentAddressLine2,
  validatePaymentCity,
  validatePaymentName,
  validatePaymentPostalCode,
  validatePaymentProvince,
  type AccountAddressCreateInput,
} from '../shared/contracts'

export type BackfillSkipReason =
  | 'missing_or_invalid_country'
  | 'missing_or_invalid_name'
  | 'missing_or_invalid_street'
  | 'missing_or_invalid_city'
  | 'missing_or_invalid_region_or_postal'
  | 'missing_or_invalid_phone_e164'
  | 'contract_rejected'
  | 'already_has_address'

export type BackfillSource = 'd4u_payment_contact' | 'order_address'

export interface RawBackfillAddress {
  first_name?: unknown
  last_name?: unknown
  company?: unknown
  address_1?: unknown
  address_2?: unknown
  city?: unknown
  province?: unknown
  postal_code?: unknown
  country_code?: unknown
  phone?: unknown
}

export type BackfillExtractionResult =
  | { ok: true; address: AccountAddressCreateInput }
  | { ok: false; reason: BackfillSkipReason; detail: string }

export interface BackfillSample {
  customer_id: string
  masked_email: string
  country_code: string
  city: string
  masked_phone: string
  source: BackfillSource
  occurred_at: string
}

export interface BackfillSummary {
  mode: 'dry_run' | 'apply'
  business_env: string
  scanned_customers: number
  eligible_customers: number
  written_addresses: number
  skipped_no_paid_order: number
  skipped_invalid_address: number
  skipped_reasons: Record<BackfillSkipReason, number>
  samples: BackfillSample[]
}

export interface BackfillOptions {
  apply?: boolean
  limit?: number
  sampleLimit?: number
  businessEnv?: string
  now?: Date
}

function emptySkipReasons(): Record<BackfillSkipReason, number> {
  return {
    missing_or_invalid_country: 0,
    missing_or_invalid_name: 0,
    missing_or_invalid_street: 0,
    missing_or_invalid_city: 0,
    missing_or_invalid_region_or_postal: 0,
    missing_or_invalid_phone_e164: 0,
    contract_rejected: 0,
    already_has_address: 0,
  }
}

export function maskEmailForSummary(email: string | null | undefined): string {
  const clean = typeof email === 'string' ? email.trim().toLowerCase() : ''
  const at = clean.lastIndexOf('@')
  if (at <= 0) return '***'
  return `${clean[0]}***${clean.slice(at)}`
}

export function maskPhoneForSummary(phone: string | null | undefined): string {
  const clean = typeof phone === 'string' ? phone.trim() : ''
  if (clean.length <= 4) return '***'
  const prefix = clean.startsWith('+') ? clean.slice(0, Math.min(3, clean.length - 4)) : ''
  const suffix = clean.slice(-4)
  return `${prefix}******${suffix}`
}

function optionalTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

export function extractValidatedBackfillAddress(
  raw: RawBackfillAddress | null | undefined
): BackfillExtractionResult {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, reason: 'missing_or_invalid_street', detail: 'Empty address payload' }
  }

  const countryCode =
    typeof raw.country_code === 'string' ? raw.country_code.trim().toUpperCase() : ''
  if (!countryCode || !isSupportedAccountCountryCode(countryCode)) {
    return { ok: false, reason: 'missing_or_invalid_country', detail: 'Unsupported country code' }
  }

  const firstErr = validatePaymentName(raw.first_name, 'first_name')
  if (firstErr) {
    return { ok: false, reason: 'missing_or_invalid_name', detail: firstErr }
  }
  const lastErr = validatePaymentName(raw.last_name, 'last_name')
  if (lastErr) {
    return { ok: false, reason: 'missing_or_invalid_name', detail: lastErr }
  }

  const address2 = optionalTrimmedString(raw.address_2)
  if (address2 !== undefined) {
    const addr2Err = validatePaymentAddressLine2(address2)
    if (addr2Err) {
      return { ok: false, reason: 'missing_or_invalid_street', detail: addr2Err }
    }
  }
  const addr1Err = validatePaymentAddressLine1(raw.address_1, address2)
  if (addr1Err) {
    return { ok: false, reason: 'missing_or_invalid_street', detail: addr1Err }
  }

  const cityErr = validatePaymentCity(raw.city)
  if (cityErr) {
    return { ok: false, reason: 'missing_or_invalid_city', detail: cityErr }
  }

  const usOrCa = countryCode === 'US' || countryCode === 'CA'
  const province = optionalTrimmedString(raw.province)
  const provinceErr = validatePaymentProvince(province, countryCode)
  if (provinceErr) {
    return { ok: false, reason: 'missing_or_invalid_region_or_postal', detail: provinceErr }
  }

  const postalCode = optionalTrimmedString(raw.postal_code)
  const postalErr = validatePaymentPostalCode(postalCode, countryCode, { required: usOrCa })
  if (postalErr) {
    return { ok: false, reason: 'missing_or_invalid_region_or_postal', detail: postalErr }
  }

  const phoneParsed = parseAndNormalizePaymentPhone(raw.phone, countryCode)
  if (!phoneParsed.ok) {
    return { ok: false, reason: 'missing_or_invalid_phone_e164', detail: phoneParsed.error }
  }

  const company = optionalTrimmedString(raw.company)
  const candidate: Record<string, unknown> = {
    first_name: String(raw.first_name).trim(),
    last_name: String(raw.last_name).trim(),
    address_1: String(raw.address_1).trim(),
    city: String(raw.city).trim(),
    country_code: countryCode,
    phone: phoneParsed.value.e164,
    is_default_shipping: true,
    is_default_billing: true,
  }
  if (address2 !== undefined) candidate.address_2 = address2
  if (province !== undefined) candidate.province = province
  if (postalCode !== undefined) candidate.postal_code = postalCode
  if (company !== undefined) {
    try {
      accountInput.updateAddress({ company })
      candidate.company = company
    } catch {
      // Optional company text with legacy junk never blocks a valid shipping address.
    }
  }

  try {
    const validated = accountInput.createAddress(candidate)
    return { ok: true, address: validated }
  } catch (error) {
    return {
      ok: false,
      reason: 'contract_rejected',
      detail: error instanceof Error ? error.message : 'Contract validation failed',
    }
  }
}

interface CandidateOrderRow {
  customer_id: string
  customer_email: string
  source: BackfillSource
  occurred_at: string
  shipping_address: RawBackfillAddress | null
}

async function tableExists(db: Connection, tableName: string): Promise<boolean> {
  const { rows } = await db.query<{ present: boolean }>(
    `SELECT to_regclass($1) IS NOT NULL AS present`,
    [tableName]
  )
  return Boolean(rows[0]?.present)
}

async function hasDeletedAtColumn(db: Connection, tableName: string): Promise<boolean> {
  const { rows } = await db.query<{ present: boolean }>(
    `SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'deleted_at'
    ) AS present`,
    [tableName]
  )
  return Boolean(rows[0]?.present)
}

export async function backfillCustomerAddresses(
  db: Connection,
  options: BackfillOptions = {}
): Promise<BackfillSummary> {
  const apply = options.apply === true
  const limit =
    typeof options.limit === 'number' && Number.isFinite(options.limit) && options.limit > 0
      ? Math.floor(options.limit)
      : undefined
  const sampleLimit =
    typeof options.sampleLimit === 'number' &&
    Number.isFinite(options.sampleLimit) &&
    options.sampleLimit >= 0
      ? Math.floor(options.sampleLimit)
      : 10
  const envName = options.businessEnv?.trim() || businessEnvironment()
  const nowIso = (options.now ?? new Date()).toISOString()

  const summary: BackfillSummary = {
    mode: apply ? 'apply' : 'dry_run',
    business_env: envName,
    scanned_customers: 0,
    eligible_customers: 0,
    written_addresses: 0,
    skipped_no_paid_order: 0,
    skipped_invalid_address: 0,
    skipped_reasons: emptySkipReasons(),
    samples: [],
  }

  const [
    hasPaymentContact,
    hasCustomIntent,
    hasOrderTable,
    hasOrderAddressTable,
    hasOrderPaymentCollection,
    hasPaymentTable,
    customerAddressHasDeletedAt,
  ] = await Promise.all([
    tableExists(db, 'public.d4u_payment_contact'),
    tableExists(db, 'public.d4u_custom_payment_intent'),
    tableExists(db, 'public."order"'),
    tableExists(db, 'public.order_address'),
    tableExists(db, 'public.order_payment_collection'),
    tableExists(db, 'public.payment'),
    hasDeletedAtColumn(db, 'customer_address'),
  ])

  const activeAddressPredicate = customerAddressHasDeletedAt
    ? 'ca.customer_id = c.id AND ca.deleted_at IS NULL'
    : 'ca.customer_id = c.id'

  const customersSql = `
    SELECT c.id, lower(btrim(c.email)) AS email
    FROM public.customer c
    WHERE c.deleted_at IS NULL
      AND c.has_account = true
      AND c.email IS NOT NULL
      AND btrim(c.email) <> ''
      AND NOT EXISTS (
        SELECT 1 FROM public.customer_address ca
        WHERE ${activeAddressPredicate}
      )
    ORDER BY c.id ASC
    ${limit ? `LIMIT ${limit}` : ''}
  `
  const { rows: targetCustomers } = await db.query<{ id: string; email: string }>(customersSql)
  summary.scanned_customers = targetCustomers.length
  if (targetCustomers.length === 0) {
    return summary
  }

  const customerIds = targetCustomers.map((c) => c.id)
  const customerEmailById = new Map(targetCustomers.map((c) => [c.id, c.email]))

  const candidatesByCustomer = new Map<string, CandidateOrderRow[]>()
  const pushCandidate = (row: CandidateOrderRow) => {
    const list = candidatesByCustomer.get(row.customer_id) ?? []
    list.push(row)
    candidatesByCustomer.set(row.customer_id, list)
  }

  // 1. Frozen verified payment contacts from real captured/settled payments.
  if (hasPaymentContact && hasPaymentTable) {
    const { rows: contactRows } = await db.query<{
      customer_id: string
      occurred_at: string
      shipping_address: RawBackfillAddress | null
    }>(
      `
      SELECT
        c.id AS customer_id,
        coalesce(p.captured_at, f.created_at)::text AS occurred_at,
        f.contact_json->'shipping_address' AS shipping_address
      FROM public.customer c
      JOIN public.d4u_payment_contact f
        ON f.business_env = $1
       AND f.target_type IN ('cart', 'invoice')
       AND (
         f.contact_json->>'customer_id' = c.id
         OR lower(btrim(coalesce(f.contact_json->>'owner_email', ''))) = lower(btrim(c.email))
       )
       AND lower(btrim(coalesce(f.contact_json->>'email', ''))) = lower(btrim(c.email))
      JOIN public.payment p
        ON p.payment_session_id = f.session_id
       AND p.deleted_at IS NULL
       AND p.captured_at IS NOT NULL
      WHERE c.id = ANY($2::text[])
      ORDER BY coalesce(p.captured_at, f.created_at) DESC, f.session_id DESC
      `,
      [envName, customerIds]
    )
    for (const row of contactRows) {
      pushCandidate({
        customer_id: row.customer_id,
        customer_email: customerEmailById.get(row.customer_id) ?? '',
        source: 'd4u_payment_contact',
        occurred_at: String(row.occurred_at),
        shipping_address: row.shipping_address,
      })
    }
  }

  if (hasPaymentContact && hasCustomIntent) {
    const { rows: cardContactRows } = await db.query<{
      customer_id: string
      occurred_at: string
      shipping_address: RawBackfillAddress | null
    }>(
      `
      SELECT
        c.id AS customer_id,
        coalesce(pi.updated_at, f.created_at)::text AS occurred_at,
        f.contact_json->'shipping_address' AS shipping_address
      FROM public.customer c
      JOIN public.d4u_custom_payment_intent pi
        ON pi.customer_id = c.id
       AND pi.status = 'settled'
      JOIN public.d4u_payment_contact f
        ON f.business_env = $1
       AND f.target_type = 'payment_card'
       AND f.session_id = pi.intent_no
       AND lower(btrim(coalesce(f.contact_json->>'email', ''))) = lower(btrim(c.email))
      WHERE c.id = ANY($2::text[])
      ORDER BY coalesce(pi.updated_at, f.created_at) DESC, f.session_id DESC
      `,
      [envName, customerIds]
    )
    for (const row of cardContactRows) {
      pushCandidate({
        customer_id: row.customer_id,
        customer_email: customerEmailById.get(row.customer_id) ?? '',
        source: 'd4u_payment_contact',
        occurred_at: String(row.occurred_at),
        shipping_address: row.shipping_address,
      })
    }
  }

  // 2. Native Medusa paid orders with shipping_address_id -> order_address.
  if (hasOrderTable && hasOrderAddressTable && hasOrderPaymentCollection && hasPaymentTable) {
    const { rows: orderRows } = await db.query<{
      customer_id: string
      occurred_at: string
      first_name: string | null
      last_name: string | null
      company: string | null
      address_1: string | null
      address_2: string | null
      city: string | null
      province: string | null
      postal_code: string | null
      country_code: string | null
      phone: string | null
    }>(
      `
      SELECT
        o.customer_id,
        max(coalesce(p.captured_at, o.created_at))::text AS occurred_at,
        a.first_name,
        a.last_name,
        a.company,
        a.address_1,
        a.address_2,
        a.city,
        a.province,
        a.postal_code,
        a.country_code,
        a.phone
      FROM public."order" o
      JOIN public.order_payment_collection opc
        ON opc.order_id = o.id
       AND opc.deleted_at IS NULL
      JOIN public.payment p
        ON p.payment_collection_id = opc.payment_collection_id
       AND p.deleted_at IS NULL
       AND p.captured_at IS NOT NULL
      JOIN public.order_address a
        ON a.id = o.shipping_address_id
       AND a.deleted_at IS NULL
      WHERE o.customer_id = ANY($1::text[])
        AND o.deleted_at IS NULL
        AND o.is_draft_order = false
        AND o.status <> 'canceled'
      GROUP BY
        o.id, o.customer_id,
        a.first_name, a.last_name, a.company, a.address_1, a.address_2,
        a.city, a.province, a.postal_code, a.country_code, a.phone
      ORDER BY max(coalesce(p.captured_at, o.created_at)) DESC, o.id DESC
      `,
      [customerIds]
    )
    for (const row of orderRows) {
      pushCandidate({
        customer_id: row.customer_id,
        customer_email: customerEmailById.get(row.customer_id) ?? '',
        source: 'order_address',
        occurred_at: String(row.occurred_at),
        shipping_address: {
          first_name: row.first_name,
          last_name: row.last_name,
          company: row.company,
          address_1: row.address_1,
          address_2: row.address_2,
          city: row.city,
          province: row.province,
          postal_code: row.postal_code,
          country_code: row.country_code,
          phone: row.phone,
        },
      })
    }
  }

  const plan: Array<{
    customer_id: string
    customer_email: string
    source: BackfillSource
    occurred_at: string
    address: AccountAddressCreateInput
    dedup_key: string
  }> = []

  for (const customer of targetCustomers) {
    const candidates = candidatesByCustomer.get(customer.id) ?? []
    if (candidates.length === 0) {
      summary.skipped_no_paid_order += 1
      continue
    }

    candidates.sort((a, b) => {
      const timeDiff = Date.parse(b.occurred_at) - Date.parse(a.occurred_at)
      if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff
      if (a.source === b.source) return 0
      return a.source === 'd4u_payment_contact' ? -1 : 1
    })

    // Strictly evaluate the most recent real paid order (with source tie-break).
    const latest = candidates[0]
    const extracted = extractValidatedBackfillAddress(latest.shipping_address)
    if (!extracted.ok) {
      summary.skipped_invalid_address += 1
      summary.skipped_reasons[extracted.reason] += 1
      continue
    }

    summary.eligible_customers += 1
    plan.push({
      customer_id: customer.id,
      customer_email: customer.email,
      source: latest.source,
      occurred_at: latest.occurred_at,
      address: extracted.address,
      dedup_key: accountAddressDedupKey(extracted.address),
    })

    if (summary.samples.length < sampleLimit) {
      summary.samples.push({
        customer_id: customer.id,
        masked_email: maskEmailForSummary(customer.email),
        country_code: extracted.address.country_code,
        city: extracted.address.city,
        masked_phone: maskPhoneForSummary(extracted.address.phone),
        source: latest.source,
        occurred_at: latest.occurred_at,
      })
    }
  }

  if (!apply || plan.length === 0) {
    return summary
  }

  for (const item of plan) {
    await db.query('BEGIN')
    try {
      await db.query(
        `SELECT pg_advisory_xact_lock(hashtextextended('d4u-account:customer:' || $1, 0))`,
        [item.customer_id]
      )
      const existingCheck = await db.query<{ id: string }>(
        `SELECT id FROM public.customer_address
         WHERE customer_id = $1 ${customerAddressHasDeletedAt ? 'AND deleted_at IS NULL' : ''}
         LIMIT 1`,
        [item.customer_id]
      )
      if (existingCheck.rows.length > 0) {
        await db.query('COMMIT')
        summary.skipped_reasons.already_has_address += 1
        continue
      }

      const id = `cuaddr_${randomUUID().replace(/-/g, '')}`
      const a = item.address
      await db.query(
        `INSERT INTO public.customer_address (
          id, customer_id, address_name, is_default_shipping, is_default_billing,
          company, first_name, last_name, address_1, address_2,
          city, country_code, province, postal_code, phone,
          metadata, created_at, updated_at
        ) VALUES (
          $1, $2, NULL, true, true,
          $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12,
          $13::jsonb, now(), now()
        )`,
        [
          id,
          item.customer_id,
          a.company ?? null,
          a.first_name,
          a.last_name,
          a.address_1,
          a.address_2 ?? null,
          a.city,
          a.country_code.toLowerCase(),
          a.province ?? null,
          a.postal_code ?? null,
          a.phone,
          JSON.stringify({
            backfill_source: item.source,
            backfilled_at: nowIso,
            dedup_key_v1: item.dedup_key,
          }),
        ]
      )
      await db.query('COMMIT')
      summary.written_addresses += 1
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    }
  }

  return summary
}

async function main() {
  const { values } = parseArgs({
    options: {
      apply: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      limit: { type: 'string' },
      sample: { type: 'string' },
      'business-env': { type: 'string' },
    },
    strict: true,
  })

  if (values.apply && values['dry-run']) {
    throw new Error('Cannot combine --apply and --dry-run')
  }

  const databaseUrl = process.env.DATABASE_URL?.trim()
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required')
  }

  const limit = values.limit ? Number(values.limit) : undefined
  if (values.limit !== undefined && (!Number.isInteger(limit) || (limit ?? 0) <= 0)) {
    throw new Error('--limit must be a positive integer')
  }

  const sampleLimit = values.sample ? Number(values.sample) : 10
  if (values.sample !== undefined && (!Number.isInteger(sampleLimit) || sampleLimit < 0)) {
    throw new Error('--sample must be a non-negative integer')
  }

  const client = new Client({ connectionString: databaseUrl })
  await client.connect()
  try {
    const summary = await backfillCustomerAddresses(client as unknown as Connection, {
      apply: Boolean(values.apply),
      limit,
      sampleLimit,
      businessEnv: values['business-env'],
    })
    console.log(JSON.stringify(summary, null, 2))
  } finally {
    await client.end()
  }
}

if (require.main === module) {
  void main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
