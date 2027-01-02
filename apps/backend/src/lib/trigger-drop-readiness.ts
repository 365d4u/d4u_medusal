import type { Connection } from '../modules/customization/store'
import { ordinaryOrderSql } from './custom-native-order'

export const LEGACY_MEDUSA_TRIGGER_TABLES = [
  'order',
  'order_address',
  'order_line_item',
  'order_item',
  'order_change',
  'payment_session',
  'payment',
  'capture',
  'refund',
  'payment_collection',
] as const

export const CONTENT_RECORD_TRIGGER_TABLE = 'd4u_content_record' as const

export interface TriggerDropReadinessCheck {
  readonly id:
    | 'core_audit_objects'
    | 'active_legacy_installment_sessions'
    | 'recent_legacy_order_invoices'
    | 'installed_d4u_invoice_change_triggers'
  readonly ok: boolean
  readonly summary: string
  readonly details: Record<string, unknown>
}

export interface TriggerDropReadinessReport {
  readonly ready: boolean
  readonly checked_at: string
  readonly lookback_hours: number
  readonly checks: readonly TriggerDropReadinessCheck[]
}

export interface TriggerDropReadinessOptions {
  now?: Date
  lookbackHours?: number
}

const LEGACY_INSTALLMENT_PROVIDERS = [
  'pp_oceanpayment-klarna_oceanpayment',
  'pp_oceanpayment-afterpay_oceanpayment',
] as const

/**
 * Pure read-only readiness probe executed before running
 * `apps/backend/scripts/sql/drop-legacy-invoice-triggers.sql`.
 *
 * Verifies:
 * 1. Core audit and `d4u_invoice` objects are intact.
 * 2. Zero active/unfinished legacy `payment_session` installment sessions in the lookback window (default 48h).
 * 3. Zero newly created legacy Medusa `"order"` manual invoices in the lookback window (default 48h).
 * 4. Complete inventory of currently installed `d4u_invoice_change` triggers on the 10 Medusa native tables
 *    plus `d4u_content_record`.
 */
export async function checkTriggerDropReadiness(
  db: Connection,
  options: TriggerDropReadinessOptions = {},
): Promise<TriggerDropReadinessReport> {
  const now = options.now ?? new Date()
  let lookbackHours = 48
  if (options.lookbackHours !== undefined) {
    if (
      typeof options.lookbackHours !== 'number' ||
      !Number.isInteger(options.lookbackHours) ||
      options.lookbackHours < 1 ||
      options.lookbackHours > 24 * 30
    ) {
      throw new RangeError('lookbackHours must be a positive integer between 1 and 720.')
    }
    lookbackHours = options.lookbackHours
  }
  const cutoffIso = new Date(now.getTime() - lookbackHours * 3600_000).toISOString()

  // 1. Core audit & d4u_invoice schema objects
  const { rows: [coreRow] } = await db.query<{
    has_audit_table: boolean
    has_audit_event_key_idx: boolean
    has_actor_name_fn: boolean
    has_d4u_invoice: boolean
    has_d4u_invoice_item: boolean
    has_d4u_invoice_refund: boolean
    has_payment_session: boolean
    has_order: boolean
    has_content_record: boolean
    has_custom_order: boolean
  }>(`SELECT
    to_regclass('public.d4u_invoice_audit') IS NOT NULL AS has_audit_table,
    to_regclass('d4u_invoice_audit_event_key') IS NOT NULL AS has_audit_event_key_idx,
    to_regprocedure('d4u_invoice_actor_name(text)') IS NOT NULL AS has_actor_name_fn,
    to_regclass('public.d4u_invoice') IS NOT NULL AS has_d4u_invoice,
    to_regclass('public.d4u_invoice_item') IS NOT NULL AS has_d4u_invoice_item,
    to_regclass('public.d4u_invoice_refund') IS NOT NULL AS has_d4u_invoice_refund,
    to_regclass('public.payment_session') IS NOT NULL AS has_payment_session,
    to_regclass('public."order"') IS NOT NULL AS has_order,
    to_regclass('public.d4u_content_record') IS NOT NULL AS has_content_record,
    to_regclass('public.d4u_custom_order') IS NOT NULL AS has_custom_order`)

  const missingCoreObjects: string[] = []
  if (!coreRow?.has_audit_table) missingCoreObjects.push('public.d4u_invoice_audit')
  if (!coreRow?.has_audit_event_key_idx) missingCoreObjects.push('d4u_invoice_audit_event_key')
  if (!coreRow?.has_actor_name_fn) missingCoreObjects.push('d4u_invoice_actor_name(text)')
  if (!coreRow?.has_d4u_invoice) missingCoreObjects.push('public.d4u_invoice')
  if (!coreRow?.has_d4u_invoice_item) missingCoreObjects.push('public.d4u_invoice_item')
  if (!coreRow?.has_d4u_invoice_refund) missingCoreObjects.push('public.d4u_invoice_refund')

  const coreCheck: TriggerDropReadinessCheck = {
    id: 'core_audit_objects',
    ok: missingCoreObjects.length === 0,
    summary:
      missingCoreObjects.length === 0
        ? 'All 6 core audit and d4u_invoice objects are present.'
        : `Missing required objects: ${missingCoreObjects.join(', ')}`,
    details: {
      missing: missingCoreObjects,
      d4u_invoice_audit: Boolean(coreRow?.has_audit_table),
      d4u_invoice_audit_event_key: Boolean(coreRow?.has_audit_event_key_idx),
      d4u_invoice_actor_name: Boolean(coreRow?.has_actor_name_fn),
      d4u_invoice: Boolean(coreRow?.has_d4u_invoice),
      d4u_invoice_item: Boolean(coreRow?.has_d4u_invoice_item),
      d4u_invoice_refund: Boolean(coreRow?.has_d4u_invoice_refund),
    },
  }

  // 2. Active/unfinished legacy invoice installment payment_sessions in lookback window
  let activeSessionCount = 0
  let activeSessionSamples: Array<{ id: string; status: string; provider_id: string | null }> = []
  if (coreRow?.has_payment_session) {
    const contentInvoicePredicate = coreRow.has_content_record
      ? `OR EXISTS (
          SELECT 1 FROM public.d4u_content_record r
          WHERE r.key LIKE 'invoice:%'
            AND r.deleted_at IS NULL
            AND r.payload->>'payment_collection_id' = s.payment_collection_id
        )`
      : ''
    const { rows } = await db.query<{
      id: string
      status: string
      provider_id: string | null
      total_count: string
    }>(
      `WITH active AS (
         SELECT s.id, s.status::text AS status, s.provider_id
         FROM public.payment_session s
         WHERE s.deleted_at IS NULL
           AND s.status::text IN ('pending', 'requires_more', 'authorized')
           AND GREATEST(COALESCE(s.updated_at, s.created_at), s.created_at) >= $1::timestamptz
           AND (
             COALESCE(s.data->>'mode', '') = 'installment'
             OR s.provider_id = ANY($2::text[])
           )
           AND (
             COALESCE(s.data->>'invoice_number', '') <> ''
             ${contentInvoicePredicate}
           )
       )
       SELECT id, status, provider_id, (SELECT count(*) FROM active)::text AS total_count
       FROM active
       ORDER BY id
       LIMIT 20`,
      [cutoffIso, [...LEGACY_INSTALLMENT_PROVIDERS]],
    )
    activeSessionCount = rows.length ? Number(rows[0].total_count) : 0
    activeSessionSamples = rows.map(r => ({ id: r.id, status: r.status, provider_id: r.provider_id }))
  }

  const sessionsCheck: TriggerDropReadinessCheck = {
    id: 'active_legacy_installment_sessions',
    ok: activeSessionCount === 0,
    summary:
      activeSessionCount === 0
        ? `Zero active legacy installment payment_session rows in the last ${lookbackHours}h.`
        : `Found ${activeSessionCount} active legacy installment payment_session row(s) in the last ${lookbackHours}h.`,
    details: {
      cutoff: cutoffIso,
      count: activeSessionCount,
      sample_sessions: activeSessionSamples,
    },
  }

  // 3. Newly created legacy Medusa "order" manual invoices in lookback window
  let recentLegacyInvoiceCount = 0
  let recentLegacyInvoiceSamples: Array<{ id: string; display_id: string | null; created_at: string }> = []
  if (coreRow?.has_order) {
    const contentRecordMatch = coreRow.has_content_record
      ? `OR EXISTS (
          SELECT 1 FROM public.d4u_content_record r
          WHERE r.key = 'invoice:' || o.display_id::text
            AND r.deleted_at IS NULL
            AND r.payload->>'order_id' = o.id
        )`
      : ''
    const ordinaryPredicate = coreRow.has_custom_order
      ? ordinaryOrderSql
      : `COALESCE(o.metadata->>'custom_order','false')<>'true' AND COALESCE(o.metadata->>'d4u_custom_order','false')<>'true'`
    const { rows } = await db.query<{
      id: string
      display_id: string | null
      created_at: Date | string
      total_count: string
    }>(
      `WITH recent AS (
         SELECT o.id, o.display_id::text AS display_id, o.created_at
         FROM public."order" o
         WHERE o.deleted_at IS NULL
           AND NOT COALESCE(o.is_draft_order, false)
           AND ${ordinaryPredicate}
           AND o.created_at >= $1::timestamptz
           AND (
             COALESCE(o.metadata->>'is_invoice', 'false') = 'true'
             ${contentRecordMatch}
           )
       )
       SELECT id, display_id, created_at, (SELECT count(*) FROM recent)::text AS total_count
       FROM recent
       ORDER BY created_at DESC, id
       LIMIT 20`,
      [cutoffIso],
    )
    recentLegacyInvoiceCount = rows.length ? Number(rows[0].total_count) : 0
    recentLegacyInvoiceSamples = rows.map(r => ({
      id: r.id,
      display_id: r.display_id,
      created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    }))
  }

  const recentOrdersCheck: TriggerDropReadinessCheck = {
    id: 'recent_legacy_order_invoices',
    ok: recentLegacyInvoiceCount === 0,
    summary:
      recentLegacyInvoiceCount === 0
        ? `Zero legacy Medusa "order" manual invoices created in the last ${lookbackHours}h.`
        : `Found ${recentLegacyInvoiceCount} legacy Medusa "order" manual invoice(s) created in the last ${lookbackHours}h.`,
    details: {
      cutoff: cutoffIso,
      count: recentLegacyInvoiceCount,
      sample_orders: recentLegacyInvoiceSamples,
    },
  }

  // 4. Inventory of d4u_invoice_change triggers across the 10 Medusa native tables + d4u_content_record
  const allTriggerTables = [...LEGACY_MEDUSA_TRIGGER_TABLES, CONTENT_RECORD_TRIGGER_TABLE]
  const { rows: triggerRows } = await db.query<{
    table_name: string
    table_exists: boolean
    installed: boolean
    enabled: string | null
  }>(
    `SELECT
       t.name AS table_name,
       to_regclass(format('public.%I', t.name)) IS NOT NULL AS table_exists,
       EXISTS (
         SELECT 1 FROM pg_trigger tg
         WHERE tg.tgrelid = to_regclass(format('public.%I', t.name))
           AND tg.tgname = 'd4u_invoice_change'
           AND NOT tg.tgisinternal
       ) AS installed,
       (
         SELECT tg.tgenabled::text FROM pg_trigger tg
         WHERE tg.tgrelid = to_regclass(format('public.%I', t.name))
           AND tg.tgname = 'd4u_invoice_change'
           AND NOT tg.tgisinternal
         LIMIT 1
       ) AS enabled
     FROM unnest($1::text[]) WITH ORDINALITY AS t(name, ord)
     ORDER BY t.ord`,
    [allTriggerTables],
  )

  const medusaNativeTables = triggerRows
    .filter(r => r.table_name !== CONTENT_RECORD_TRIGGER_TABLE)
    .map(r => ({
      table: r.table_name,
      table_exists: r.table_exists,
      installed: r.installed,
      enabled: r.enabled,
    }))
  const contentRecordRow = triggerRows.find(r => r.table_name === CONTENT_RECORD_TRIGGER_TABLE)
  const installedNativeTables = medusaNativeTables.filter(r => r.installed).map(r => r.table)

  const triggerInventoryCheck: TriggerDropReadinessCheck = {
    id: 'installed_d4u_invoice_change_triggers',
    ok: true,
    summary: `${installedNativeTables.length}/${LEGACY_MEDUSA_TRIGGER_TABLES.length} legacy Medusa native table triggers currently installed; d4u_content_record trigger ${contentRecordRow?.installed ? 'installed' : 'not installed'}.`,
    details: {
      medusa_native_installed_count: installedNativeTables.length,
      medusa_native_installed_tables: installedNativeTables,
      medusa_native_tables: medusaNativeTables,
      content_record: contentRecordRow
        ? {
            table: contentRecordRow.table_name,
            table_exists: contentRecordRow.table_exists,
            installed: contentRecordRow.installed,
            enabled: contentRecordRow.enabled,
          }
        : {
            table: CONTENT_RECORD_TRIGGER_TABLE,
            table_exists: false,
            installed: false,
            enabled: null,
          },
    },
  }

  const checks: TriggerDropReadinessCheck[] = [
    coreCheck,
    sessionsCheck,
    recentOrdersCheck,
    triggerInventoryCheck,
  ]

  return {
    ready: checks.every(c => c.ok),
    checked_at: now.toISOString(),
    lookback_hours: lookbackHours,
    checks,
  }
}
