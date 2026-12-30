import type { Connection } from '../customization/store'
import type { Quote } from './types'

export type AllocatedGatewayOrderNo = {
  baseOrderNo: string
  gatewayOrderNo: string
  seq: number
}

const PURE_NUMERIC_REF = /^([1-9]\d{0,12})(?:-\d{2,9})?$/
const PURE_BASE_REF = /^[1-9]\d{0,12}$/

export function readableOrderNoEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.UNIFIED_PAYMENT_READABLE_ORDER_NO_ENABLED !== 'false'
}

export function baseOrderNoFromGateway(gatewayOrderNo: string | null | undefined): string | undefined {
  if (typeof gatewayOrderNo !== 'string') return undefined
  const match = PURE_NUMERIC_REF.exec(gatewayOrderNo.trim())
  return match ? match[1] : undefined
}

export function formatGatewayOrderNo(baseOrderNo: string, seq: number, forceFirstSuffix = false): string {
  if (!PURE_BASE_REF.test(baseOrderNo)) throw new Error('Invalid base gateway order number')
  if (!Number.isInteger(seq) || seq < 1) throw new Error('Invalid gateway order sequence')
  if (seq === 1 && !forceFirstSuffix) return baseOrderNo
  return `${baseOrderNo}-${String(seq).padStart(2, '0')}`
}

async function hasTargetRefTable(db: Connection): Promise<boolean> {
  try {
    const { rows } = await db.query(`SELECT to_regclass('d4u_payment_target_ref') IS NOT NULL AS installed`)
    return rows[0]?.installed === true
  } catch (error) {
    if ((error as { code?: string })?.code === '42P01') return false
    throw error
  }
}

async function legacyOceanInvoiceOffset(db: Connection, baseOrderNo: string): Promise<number> {
  try {
    const { rows } = await db.query(
      `SELECT CASE WHEN jsonb_typeof(payload->'sessions')='array'
         THEN jsonb_array_length(payload->'sessions') ELSE 0 END AS cnt
       FROM d4u_content_record
       WHERE key=$1 AND deleted_at IS NULL`,
      ['ocean-invoice-refs:' + baseOrderNo]
    )
    const count = Number(rows[0]?.cnt ?? 0)
    return Number.isInteger(count) && count > 0 ? count : 0
  } catch (error) {
    const code = (error as { code?: string })?.code
    if (code === '42P01' || code === '42703') return 0
    throw error
  }
}

async function nextPoolOrderNo(db: Connection): Promise<string> {
  const { rows: [seqCheck] } = await db.query(
    `SELECT to_regclass('public.order_display_id_seq') IS NOT NULL AS has_native`
  )
  const sequence = seqCheck?.has_native ? 'public.order_display_id_seq' : 'd4u_payment_fallback_order_no_seq'
  const { rows: [row] } = await db.query(`SELECT nextval($1)::text AS no`, [sequence])
  const candidate = String(row?.no ?? '').trim()
  if (!PURE_BASE_REF.test(candidate)) throw new Error('Failed to allocate pooled gateway order number')
  return candidate
}

async function incrementExistingTarget(
  db: Connection,
  businessEnv: string,
  targetType: string,
  targetId: string
): Promise<{ baseOrderNo: string; seq: number } | null> {
  const { rows: [existing] } = await db.query(
    `UPDATE d4u_payment_target_ref
     SET next_seq = next_seq + 1, updated_at = now()
     WHERE business_env = $1 AND target_type = $2 AND target_id = $3
     RETURNING base_order_no, next_seq`,
    [businessEnv, targetType, targetId]
  )
  if (!existing) return null
  return {
    baseOrderNo: String(existing.base_order_no),
    seq: Number(existing.next_seq) - 1,
  }
}

/**
 * Atomically allocates a readable 6-digit numeric gateway_order_no inside the
 * UnifiedPaymentCore.create() transaction.
 *
 * - Invoice targets reuse invoice display_id, inherit legacy ocean-invoice-refs
 *   offset on first insert, and keep `-01` on first attempt for legacy 6-digit
 *   Woo bills (`created_by = 'api:woo-bill'` and `/^1\d{5}$/`).
 * - Non-invoice targets (payment_card, self_serve_deposit, custom_order, cart)
 *   claim one stable number from `public.order_display_id_seq` (falling back to
 *   `d4u_payment_fallback_order_no_seq` only in isolated test DBs without the
 *   native sequence) on first payment, then reuse that base number with `-02`,
 *   `-03`... on subsequent retries without consuming additional pool numbers.
 */
export async function allocateGatewayOrderNo(
  db: Connection,
  businessEnv: string,
  q: Pick<Quote, 'type' | 'id' | 'display' | 'plan'>,
  env: NodeJS.ProcessEnv = process.env
): Promise<AllocatedGatewayOrderNo | null> {
  if (!readableOrderNoEnabled(env)) return null
  if (!(await hasTargetRefTable(db))) return null

  const forceFirstSuffix = q.type === 'invoice' && q.plan?.legacyWoo === true && /^1\d{5}$/.test(String(q.display).trim())
  const customOrderVersion = q.type === 'custom_order' ? q.plan?.versions?.[q.id] : undefined
  const refTargetId = q.type === 'custom_order' && customOrderVersion != null
    ? `${q.id}:v${customOrderVersion}`
    : q.id

  const reused = await incrementExistingTarget(db, businessEnv, q.type, refTargetId)
  if (reused) {
    const gatewayOrderNo = formatGatewayOrderNo(reused.baseOrderNo, reused.seq, forceFirstSuffix)
    return { baseOrderNo: reused.baseOrderNo, gatewayOrderNo, seq: reused.seq }
  }

  if (q.type === 'invoice') {
    const baseOrderNo = String(q.display).trim()
    if (!PURE_BASE_REF.test(baseOrderNo)) throw new Error('Invalid invoice display number')
    const legacyOffset = await legacyOceanInvoiceOffset(db, baseOrderNo)
    const initialNextSeq = legacyOffset + 2
    const { rows: [saved] } = await db.query(
      `INSERT INTO d4u_payment_target_ref (business_env, target_type, target_id, base_order_no, next_seq, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, now(), now())
       ON CONFLICT (business_env, target_type, target_id)
       DO UPDATE SET next_seq = d4u_payment_target_ref.next_seq + 1, updated_at = now()
       RETURNING base_order_no, next_seq`,
      [businessEnv, q.type, q.id, baseOrderNo, initialNextSeq]
    )
    const seq = Number(saved.next_seq) - 1
    const resolvedBase = String(saved.base_order_no)
    return {
      baseOrderNo: resolvedBase,
      gatewayOrderNo: formatGatewayOrderNo(resolvedBase, seq, forceFirstSuffix),
      seq,
    }
  }

  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = await nextPoolOrderNo(db)
    const { rows: [saved] } = await db.query(
      `INSERT INTO d4u_payment_target_ref (business_env, target_type, target_id, base_order_no, next_seq, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 2, now(), now())
       ON CONFLICT DO NOTHING
       RETURNING base_order_no, next_seq`,
      [businessEnv, q.type, refTargetId, candidate]
    )
    if (saved) {
      const seq = Number(saved.next_seq) - 1
      const resolvedBase = String(saved.base_order_no)
      return {
        baseOrderNo: resolvedBase,
        gatewayOrderNo: formatGatewayOrderNo(resolvedBase, seq, false),
        seq,
      }
    }
    const raced = await incrementExistingTarget(db, businessEnv, q.type, refTargetId)
    if (raced) {
      return {
        baseOrderNo: raced.baseOrderNo,
        gatewayOrderNo: formatGatewayOrderNo(raced.baseOrderNo, raced.seq, false),
        seq: raced.seq,
      }
    }
  }

  throw new Error('Unable to allocate unique gateway order number')
}
