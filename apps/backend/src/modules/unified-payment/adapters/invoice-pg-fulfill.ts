import type { Pool } from 'pg'
import { isCustomNativeOrder } from '../../../lib/custom-native-order'
import { invoiceAttemptKey, invoicePaymentState } from '../../../lib/invoice-payment-status'
import {
  attachLegacyDirectSettlement,
  d4uInvoicePaymentState,
  effectiveD4uInvoiceOwnerEmail,
  findD4uInvoiceByDisplayId,
  findD4uInvoiceById,
  isD4uInvoiceId,
  isUnifiedInvoiceDirectSettleLegacyEnabled,
  loadLegacyInvoiceOrderSnapshotPg,
  recordInvoiceAudit,
  type D4uInvoiceRecord,
  type D4uInvoiceRow,
} from '../../../lib/invoice-pg'
import { legacyPaymentStatus } from '../../../lib/woo-payment-status'
import { resolveRootCustomer } from '../../customer-account/customer-root'
import { accountDatabase } from '../../customer-account/database'
import {
  allocationRoot,
  allocations,
  digest,
  eligibleTarget,
  lockFacts,
  lockOrders,
  refreshPaid,
} from '../../customer-account/order-payment-links'
import { businessEnvironment } from '../../payment-shared/environment'
import { minorUnits } from '../../payment-shared/money-amount'
import { sha256 } from '../../payment-shared/security'
import { invoiceKey, lockTarget } from '../../payment-shared/target'
import { invoiceSettledFact, legacyInvoiceSettledFact } from '../payment-fact'
import {
  changed,
  PaymentError,
  type FulfillmentAdapter,
  type Intent,
  type Quote,
} from '../types'

/**
 * Retryable non-PaymentError thrown when a worker without a Medusa container
 * encounters a legacy `"order"` invoice that still requires `postLocally()`
 * (`UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY=false`). `UnifiedPaymentCore` releases
 * the lease without consuming retry attempts or marking `manual_review_required`
 * so `165` can complete it cleanly.
 */
export class LegacyInvoicePostLocallyRequiredError extends Error {
  readonly retryable = true
  constructor(message = 'Legacy invoice requires postLocally() on backend container') {
    super(message)
    this.name = 'LegacyInvoicePostLocallyRequiredError'
  }
}

export async function fulfillD4uInvoicePg(
  pool: Pool,
  i: Intent,
  record: Pick<D4uInvoiceRecord, 'id' | 'payment_target_id'>,
) {
  const env = businessEnvironment()
  const result = await accountDatabase(pool).run(work =>
    work.transaction(async tx => {
      await lockTarget(tx, [invoiceKey(record.payment_target_id)])
      const {
        rows: [liveIntent],
      } = await tx.query<Intent>(
        `SELECT * FROM d4u_payment_intent WHERE id = $1 AND business_env = $2 FOR UPDATE`,
        [i.id, env],
      )
      if (
        !liveIntent ||
        liveIntent.status !== 'captured_pending_fulfillment' ||
        liveIntent.recovery_lease_token !== i.recovery_lease_token ||
        !liveIntent.provider_payment_id
      ) {
        changed()
      }

      const {
        rows: [inv],
      } = await tx.query<D4uInvoiceRow>(
        `SELECT * FROM public.d4u_invoice WHERE id = $1 AND business_env = $2 AND deleted_at IS NULL FOR UPDATE`,
        [record.id, env],
      )
      if (
        !inv ||
        inv.payment_target_id !== liveIntent.target_id ||
        String(inv.display_id) !== liveIntent.target_display_ref ||
        BigInt(inv.amount_cents) !== BigInt(liveIntent.amount_cents) ||
        inv.currency_code !== liveIntent.currency_code ||
        Number(inv.payment_version) !== Number(liveIntent.plan_json?.paymentVersion ?? 0)
      ) {
        changed()
      }

      const frozenTargetOrderId =
        'targetOrderId' in (liveIntent.plan_json ?? {})
          ? (liveIntent.plan_json.targetOrderId ?? null)
          : (inv.target_order_id ?? null)
      if ((inv.target_order_id ?? null) !== frozenTargetOrderId) {
        changed()
      }

      const gatewayFamily = liveIntent.channel === 'paypal' ? 'paypal' : 'ocean'
      const { rows: evRows } = await tx.query(
        `SELECT 1
           FROM d4u_payment_gateway_evidence
          WHERE business_env = $1 AND session_id = $2 AND psp_transaction_id = $3
            AND target_type = 'invoice' AND target_ref = $4 AND gateway_family = $5
            AND allocation_status = 'allocated' AND amount_minor = $6 AND currency_code = $7`,
        [
          env,
          liveIntent.intent_no,
          liveIntent.provider_payment_id,
          inv.payment_target_id,
          gatewayFamily,
          liveIntent.amount_cents,
          liveIntent.currency_code,
        ],
      )
      if (evRows.length !== 1) changed()

      const { rows: contactRows } = await tx.query(
        `SELECT contact_json, payment_version, collection_id
           FROM d4u_payment_contact
          WHERE business_env = $1 AND session_id = $2 AND target_type = 'invoice'
            AND target_id = $3 AND provider_id = $4`,
        [env, liveIntent.intent_no, inv.payment_target_id, liveIntent.provider_id],
      )
      if (contactRows.length !== 1) changed()
      const contact = contactRows[0].contact_json as Record<string, any>
      if (!contact?.email || !contact?.shipping_address || !contact?.billing_address) changed()

      // Idempotent crash recovery if d4u_invoice was already updated by this exact intent.
      if (inv.status === 'paid' && inv.paid_intent_id === liveIntent.id) {
        return { orderId: inv.id, display: String(inv.display_id) }
      }
      if (inv.status !== 'unpaid' || BigInt(inv.captured_cents) !== 0n || inv.paid_intent_id !== null) {
        changed()
      }

      const paidAt = liveIntent.captured_at ?? new Date()
      const paidTimeBasis = liveIntent.channel === 'paypal' ? 'payment_captured_at' : 'receipt_received_at'
      const heldAt = liveIntent.authorized_at ?? null
      const paidPaypalOrderId = liveIntent.channel === 'paypal' ? (liveIntent.provider_session_id ?? null) : null
      const paidGatewayOrderNo = liveIntent.gateway_order_no ?? null

      await tx.query(
        `UPDATE public.d4u_invoice
            SET status = 'paid',
                captured_cents = $2,
                paid_intent_id = $3,
                paid_at = $4,
                paid_time_basis = $5,
                held_at = $6,
                paid_provider_id = $7,
                paid_channel = $8,
                paid_transaction_id = $9,
                paid_paypal_order_id = $10,
                paid_gateway_order_no = $11,
                payer_email = $12,
                shipping_address_json = $13::jsonb,
                billing_address_json = $14::jsonb,
                version = version + 1,
                updated_at = now()
          WHERE id = $1 AND status = 'unpaid' AND captured_cents = 0`,
        [
          inv.id,
          String(inv.amount_cents),
          liveIntent.id,
          paidAt,
          paidTimeBasis,
          heldAt,
          liveIntent.provider_id,
          liveIntent.channel,
          liveIntent.provider_payment_id,
          paidPaypalOrderId,
          paidGatewayOrderNo,
          String(contact.email).trim().toLowerCase(),
          JSON.stringify(contact.shipping_address),
          JSON.stringify(contact.billing_address),
        ],
      )

      // Atomically project d4u_order_payment_link & refreshPaid in the same PG transaction.
      const {
        rows: [linkTable],
      } = await tx.query<{ ready: boolean }>(
        "SELECT to_regclass('public.d4u_order_payment_link') IS NOT NULL AS ready",
      )
      if (linkTable?.ready) {
        const cap = {
          family: gatewayFamily,
          tx: liveIntent.provider_payment_id,
          kind: 'invoice' as const,
          ref: inv.id,
          amount: String(inv.amount_cents),
          at: paidAt,
        }
        const factKeys = ['K:' + digest([cap.family, cap.tx]), 'invoice:' + inv.id]
        if (frozenTargetOrderId) factKeys.push('order:' + frozenTargetOrderId)
        await lockFacts(tx, factKeys)
        const ledger = await allocations(tx, cap)
        const existingCap = ledger.existing('cap')
        let targetKey = existingCap[0]?.target_key ?? 'unallocated'
        if (!existingCap.length && frozenTargetOrderId) {
          const {
            rows: [orderRow],
          } = await tx.query('SELECT * FROM d4u_order WHERE id = $1 FOR UPDATE', [frozenTargetOrderId])
          const ownerRoot = inv.owner_customer_id
            ? (await resolveRootCustomer(tx, { medusa_customer_id: inv.owner_customer_id }))?.root_customer_no
            : null
          const familyRoot = orderRow && eligibleTarget(orderRow) ? await allocationRoot(tx, orderRow) : null
          if (familyRoot && (!ownerRoot || familyRoot === ownerRoot)) {
            targetKey = 'order:' + orderRow.id
          }
        }
        const targetOrderIds = targetKey.startsWith('order:') ? [targetKey.slice(6)] : []
        const orders = targetOrderIds.length ? await lockOrders(tx, targetOrderIds) : []
        const before = new Map(orders.map(o => [o.id, ledger.balance('order:' + o.id)]))
        await ledger.capture([{ target: targetKey, cents: BigInt(inv.amount_cents) }])
        await ledger.verify()
        if (orders.length) {
          const changes = new Map<string, bigint>()
          for (const o of orders) {
            changes.set(o.id, ledger.balance('order:' + o.id) - before.get(o.id)!)
          }
          await refreshPaid(tx, orders, changes)
        }
      }

      await recordInvoiceAudit(tx, {
        invoiceId: inv.id,
        invoiceNumber: inv.display_id,
        source: 'd4u_invoice',
        operation: 'PAYMENT_CAPTURED',
        actor: 'payment_link',
        beforeValue: {
          id: inv.id,
          display_id: Number(inv.display_id),
          status: inv.status,
          captured_cents: 0,
        },
        afterValue: {
          id: inv.id,
          invoice_id: inv.id,
          display_id: Number(inv.display_id),
          status: 'paid',
          captured_cents: Number(inv.amount_cents),
          paid_intent_id: liveIntent.id,
          paid_at: paidAt instanceof Date ? paidAt.toISOString() : String(paidAt),
          paid_time_basis: paidTimeBasis,
          paid_provider_id: liveIntent.provider_id,
          paid_channel: liveIntent.channel,
          paid_transaction_id: liveIntent.provider_payment_id,
          paid_paypal_order_id: paidPaypalOrderId,
          paid_gateway_order_no: paidGatewayOrderNo,
        },
        eventKey: 'invoice-paid:' + liveIntent.id,
      })

      return { orderId: inv.id, display: String(inv.display_id) }
    }),
  )

  // Notify SSE listeners after commit.
  await pool.query("SELECT pg_notify('d4u_invoice_payment', $1)", [result.orderId]).catch(() => {})
  return result
}

export async function fulfillLegacyInvoiceDirectPg(
  pool: Pool,
  i: Intent,
  record: { order_id: string },
) {
  const env = businessEnvironment()
  const result = await accountDatabase(pool).run(work =>
    work.transaction(async tx => {
      await lockTarget(tx, [invoiceKey(record.order_id)])
      const {
        rows: [liveIntent],
      } = await tx.query<Intent>(
        `SELECT * FROM d4u_payment_intent WHERE id = $1 AND business_env = $2 FOR UPDATE`,
        [i.id, env],
      )
      if (
        !liveIntent ||
        liveIntent.status !== 'captured_pending_fulfillment' ||
        liveIntent.recovery_lease_token !== i.recovery_lease_token ||
        !liveIntent.provider_payment_id
      ) {
        changed()
      }
      if (liveIntent.posting_session_id !== null) {
        throw new LegacyInvoicePostLocallyRequiredError(
          'Legacy invoice with active posting_session_id must complete on backend container',
        )
      }

      const {
        rows: [orderRow],
      } = await tx.query(
        `SELECT id, display_id, status, currency_code, customer_id, email, metadata
           FROM "order"
          WHERE id = $1 AND deleted_at IS NULL
          FOR UPDATE`,
        [record.order_id],
      )
      if (
        !orderRow ||
        orderRow.id !== liveIntent.target_id ||
        orderRow.status === 'canceled' ||
        orderRow.metadata?.is_invoice !== true ||
        String(orderRow.display_id) !== liveIntent.target_display_ref ||
        String(orderRow.currency_code ?? '').toLowerCase() !== liveIntent.currency_code
      ) {
        changed()
      }

      const {
        rows: [docRow],
      } = await tx.query(
        `SELECT payload FROM d4u_content_record
          WHERE key = $1 AND deleted_at IS NULL
          FOR UPDATE`,
        ['invoice:' + String(orderRow.display_id)],
      )
      const doc = docRow?.payload
      if (
        !doc ||
        doc.order_id !== orderRow.id ||
        String(doc.display_id) !== liveIntent.target_display_ref ||
        String(doc.currency_code ?? '').toLowerCase() !== liveIntent.currency_code ||
        minorUnits(doc.amount) !== BigInt(liveIntent.amount_cents) ||
        Number(doc.payment_version ?? 0) !== Number(liveIntent.plan_json?.paymentVersion ?? 0) ||
        doc.payment_collection_id !== liveIntent.plan_json?.collection
      ) {
        changed()
      }

      const {
        rows: [pcRow],
      } = await tx.query(
        `SELECT pc.id, pc.amount, pc.captured_amount, pc.refunded_amount, pc.currency_code
           FROM order_payment_collection opc
           JOIN payment_collection pc ON pc.id = opc.payment_collection_id AND pc.deleted_at IS NULL
          WHERE opc.order_id = $1 AND opc.payment_collection_id = $2 AND opc.deleted_at IS NULL
          FOR UPDATE OF pc`,
        [orderRow.id, doc.payment_collection_id],
      )
      if (
        !pcRow ||
        minorUnits(pcRow.amount) !== BigInt(liveIntent.amount_cents) ||
        String(pcRow.currency_code ?? '').toLowerCase() !== liveIntent.currency_code
      ) {
        changed()
      }

      if (Number(pcRow.captured_amount ?? 0) > 0 || Number(pcRow.refunded_amount ?? 0) > 0) {
        changed()
      }
      const { rows: nativeCaptures } = await tx.query(
        `SELECT 1
           FROM order_payment_collection opc
           JOIN payment p ON p.payment_collection_id = opc.payment_collection_id AND p.deleted_at IS NULL
          WHERE opc.order_id = $1 AND opc.deleted_at IS NULL
            AND (p.captured_at IS NOT NULL OR EXISTS (
              SELECT 1 FROM capture c WHERE c.payment_id = p.id AND c.deleted_at IS NULL
            ))
          LIMIT 1`,
        [orderRow.id],
      )
      if (nativeCaptures.length) changed()

      const { rows: otherSettled } = await tx.query(
        `SELECT 1 FROM d4u_payment_intent
          WHERE business_env = $1 AND target_type = 'invoice' AND target_id = $2
            AND id <> $3 AND status = 'settled'
          LIMIT 1`,
        [env, orderRow.id, liveIntent.id],
      )
      if (otherSettled.length) changed()

      const gatewayFamily = liveIntent.channel === 'paypal' ? 'paypal' : 'ocean'
      const { rows: evRows } = await tx.query(
        `SELECT 1
           FROM d4u_payment_gateway_evidence
          WHERE business_env = $1 AND session_id = $2 AND psp_transaction_id = $3
            AND target_type = 'invoice' AND target_ref = $4 AND gateway_family = $5
            AND allocation_status = 'allocated' AND amount_minor >= $6 AND currency_code = $7`,
        [
          env,
          liveIntent.intent_no,
          liveIntent.provider_payment_id,
          orderRow.id,
          gatewayFamily,
          liveIntent.amount_cents,
          liveIntent.currency_code,
        ],
      )
      if (evRows.length !== 1) changed()

      const { rows: contactRows } = await tx.query(
        `SELECT contact_json, payment_version, collection_id
           FROM d4u_payment_contact
          WHERE business_env = $1 AND session_id = $2 AND target_type = 'invoice'
            AND target_id = $3 AND provider_id = $4`,
        [env, liveIntent.intent_no, orderRow.id, liveIntent.provider_id],
      )
      if (contactRows.length !== 1) changed()
      const contact = contactRows[0].contact_json as Record<string, any>
      if (!contact?.email || !contact?.shipping_address || !contact?.billing_address) changed()

      const paidAt = liveIntent.captured_at ?? new Date()
      const paidTimeBasis = liveIntent.channel === 'paypal' ? 'payment_captured_at' : 'receipt_received_at'
      const paidPaypalOrderId = liveIntent.channel === 'paypal' ? (liveIntent.provider_session_id ?? null) : null
      const paidGatewayOrderNo = liveIntent.gateway_order_no ?? null
      const docTargetOrderId =
        typeof doc.target_order_id === 'string' && doc.target_order_id ? doc.target_order_id : null
      const nativeTargetOrderId =
        typeof orderRow.metadata?.target_order_id === 'string' && orderRow.metadata.target_order_id
          ? orderRow.metadata.target_order_id
          : null
      const hasFrozenTarget = 'targetOrderId' in (liveIntent.plan_json ?? {})
      const frozenTargetOrderId = hasFrozenTarget
        ? (typeof liveIntent.plan_json.targetOrderId === 'string' && liveIntent.plan_json.targetOrderId
            ? liveIntent.plan_json.targetOrderId
            : null)
        : nativeTargetOrderId
      if (docTargetOrderId !== frozenTargetOrderId) {
        changed()
      }
      const targetOrderId = frozenTargetOrderId
      const ownerCustomerId = doc.owner_id ?? orderRow.customer_id ?? null

      const {
        rows: [linkTable],
      } = await tx.query<{ ready: boolean }>(
        "SELECT to_regclass('public.d4u_order_payment_link') IS NOT NULL AS ready",
      )
      if (linkTable?.ready) {
        const { rows: legacyPayLinks } = await tx.query(
          `SELECT 1
             FROM order_payment_collection opc
             JOIN payment p ON p.payment_collection_id = opc.payment_collection_id AND p.deleted_at IS NULL
             JOIN d4u_order_payment_link l ON l.business_env = $1 AND l.source_kind = 'invoice' AND l.source_ref = p.id
            WHERE opc.order_id = $2 AND opc.deleted_at IS NULL
            LIMIT 1`,
          [env, orderRow.id],
        )
        if (legacyPayLinks.length) changed()

        const cap = {
          family: gatewayFamily,
          tx: liveIntent.provider_payment_id,
          kind: 'invoice' as const,
          ref: orderRow.id as string,
          amount: String(liveIntent.amount_cents),
          at: paidAt,
        }
        const factKeys = ['K:' + digest([cap.family, cap.tx]), 'invoice:' + orderRow.id]
        if (targetOrderId) factKeys.push('order:' + targetOrderId)
        await lockFacts(tx, factKeys)
        const ledger = await allocations(tx, cap)
        const existingCap = ledger.existing('cap')
        let targetKey = existingCap[0]?.target_key ?? 'unallocated'
        if (!existingCap.length && targetOrderId) {
          const {
            rows: [d4uOrderRow],
          } = await tx.query('SELECT * FROM d4u_order WHERE id = $1 FOR UPDATE', [targetOrderId])
          const ownerRoot = ownerCustomerId
            ? (await resolveRootCustomer(tx, { medusa_customer_id: ownerCustomerId }))?.root_customer_no
            : null
          const familyRoot = d4uOrderRow && eligibleTarget(d4uOrderRow) ? await allocationRoot(tx, d4uOrderRow) : null
          if (familyRoot && (!ownerRoot || familyRoot === ownerRoot)) {
            targetKey = 'order:' + d4uOrderRow.id
          }
        }
        const targetOrderIds = targetKey.startsWith('order:') ? [targetKey.slice(6)] : []
        const orders = targetOrderIds.length ? await lockOrders(tx, targetOrderIds) : []
        const before = new Map(orders.map(o => [o.id, ledger.balance('order:' + o.id)]))
        await ledger.capture([{ target: targetKey, cents: BigInt(liveIntent.amount_cents) }])
        await ledger.verify()
        if (orders.length) {
          const changes = new Map<string, bigint>()
          for (const o of orders) {
            changes.set(o.id, ledger.balance('order:' + o.id) - before.get(o.id)!)
          }
          await refreshPaid(tx, orders, changes)
        }
      }

      await recordInvoiceAudit(tx, {
        invoiceId: orderRow.id,
        invoiceNumber: orderRow.display_id,
        source: 'd4u_invoice_direct_settle',
        operation: 'PAYMENT_CAPTURED',
        actor: 'payment_link',
        beforeValue: {
          id: orderRow.id,
          display_id: Number(orderRow.display_id),
          status: 'unpaid',
          captured_cents: 0,
        },
        afterValue: {
          id: orderRow.id,
          invoice_id: orderRow.id,
          display_id: Number(orderRow.display_id),
          status: 'paid',
          captured_cents: Number(liveIntent.amount_cents),
          paid_intent_id: liveIntent.id,
          paid_at: paidAt instanceof Date ? paidAt.toISOString() : String(paidAt),
          paid_time_basis: paidTimeBasis,
          paid_provider_id: liveIntent.provider_id,
          paid_channel: liveIntent.channel,
          paid_transaction_id: liveIntent.provider_payment_id,
          paid_paypal_order_id: paidPaypalOrderId,
          paid_gateway_order_no: paidGatewayOrderNo,
        },
        eventKey: 'invoice-paid:' + liveIntent.id,
      })

      return {
        orderId: String(orderRow.id),
        display: String(orderRow.display_id),
        collectionId: String(doc.payment_collection_id),
      }
    }),
  )

  await Promise.all([
    pool.query("SELECT pg_notify('d4u_invoice_payment', $1)", [result.collectionId]).catch(() => {}),
    pool.query("SELECT pg_notify('d4u_invoice_payment', $1)", [result.orderId]).catch(() => {}),
  ])
  return { orderId: result.orderId, display: result.display }
}

export async function detectExistingDirectSettlementPg(
  pool: Pool,
  i: Intent,
): Promise<'self' | 'conflict' | 'none'> {
  const env = i.business_env
  const expectedFamily = i.channel === 'paypal' ? 'paypal' : 'ocean'
  const expectedTx = i.provider_payment_id ?? ''
  const expectedAuditKey = 'invoice-paid:' + i.id
  let sawSelf = false

  const {
    rows: [tables],
  } = await pool.query<{ has_links: boolean; has_audit: boolean }>(
    `SELECT to_regclass('public.d4u_order_payment_link') IS NOT NULL AS has_links,
            to_regclass('public.d4u_invoice_audit') IS NOT NULL AS has_audit`,
  )

  if (tables?.has_links) {
    const { rows: linkRows } = await pool.query<{ gateway_family: string; external_tx_id: string }>(
      `SELECT gateway_family, external_tx_id
         FROM public.d4u_order_payment_link
        WHERE business_env = $1 AND source_kind = 'invoice' AND source_ref = $2`,
      [env, i.target_id],
    )
    if (linkRows.length) {
      const allMatchSelf =
        Boolean(expectedTx) &&
        linkRows.every(r => r.gateway_family === expectedFamily && r.external_tx_id === expectedTx)
      if (!allMatchSelf) return 'conflict'
      sawSelf = true
    }
  }

  if (tables?.has_audit) {
    const { rows: auditRows } = await pool.query<{ event_key: string | null }>(
      `SELECT event_key
         FROM public.d4u_invoice_audit
        WHERE invoice_number = $1
          AND operation = 'PAYMENT_CAPTURED'
          AND source = 'd4u_invoice_direct_settle'
        LIMIT 5`,
      [i.target_display_ref],
    )
    if (auditRows.length) {
      const allMatchSelf = auditRows.every(r => r.event_key === expectedAuditKey)
      if (!allMatchSelf) return 'conflict'
      sawSelf = true
    }
  }

  return sawSelf ? 'self' : 'none'
}

/**
 * Pure-PG InvoiceAdapter for Worker 69 (zero `@medusajs/*` imports).
 * Handles `d4u_invoice` and direct-settled legacy `"order"` invoices cleanly;
 * defers legacy `postLocally()` invoices via `LegacyInvoicePostLocallyRequiredError`
 * without poisoning them into `manual_review_required`.
 */
export class WorkerInvoiceAdapter implements FulfillmentAdapter {
  constructor(
    private pool: Pool,
    private env: NodeJS.ProcessEnv = process.env,
  ) {}

  async resolve(): Promise<Quote> {
    throw new PaymentError('WORKER_READONLY_ADAPTER')
  }

  private async loadDualStorage(displayId: string): Promise<{
    pgRow: D4uInvoiceRecord | null
    legacyRow: Record<string, any> | null
  }> {
    if (!/^\d+$/.test(displayId)) changed()
    const [pgRow, legacyRes] = await Promise.all([
      findD4uInvoiceByDisplayId(this.pool, displayId),
      this.pool.query<{ payload: Record<string, any> }>(
        `SELECT payload FROM d4u_content_record WHERE key = $1 AND deleted_at IS NULL`,
        ['invoice:' + displayId],
      ),
    ])
    const legacyRow = legacyRes.rows[0]?.payload ?? null
    if (pgRow && legacyRow) changed()
    return { pgRow, legacyRow }
  }

  private async checkD4u(i: Intent, stage: 'before_capture' | 'posting'): Promise<D4uInvoiceRecord> {
    const { pgRow, legacyRow } = await this.loadDualStorage(i.target_display_ref)
    if (legacyRow) changed()
    const live = pgRow ?? (await findD4uInvoiceById(this.pool, i.target_id))
    if (!live || String(live.display_id) !== i.target_display_ref) changed()
    const cents = live.amount_cents
    if (!Number.isSafeInteger(cents) || cents <= 0) changed()
    if (live.captured_cents > 0 && (live.captured_cents !== cents || live.refunded_cents > 0)) {
      changed()
    }
    const paymentVersion = Number(live.payment_version ?? 0)
    if (
      live.payment_target_id !== i.target_id ||
      String(live.display_id) !== i.target_display_ref ||
      'd4u_inv:' + live.id !== i.plan_json.collection ||
      cents !== Number(i.amount_cents) ||
      live.currency_code !== i.currency_code ||
      (live.owner_id ?? null) !== i.customer_id ||
      (effectiveD4uInvoiceOwnerEmail(live) || null) !== i.owner_email ||
      paymentVersion !== Number(i.plan_json.paymentVersion ?? 0)
    ) {
      changed()
    }
    const revision = sha256(
      JSON.stringify([
        String(live.display_id),
        cents,
        live.currency_code,
        paymentVersion,
        live.contact_version ?? 0,
        live.target_order_id ?? null,
      ]),
    )
    const target = 'targetOrderId' in i.plan_json ? i.plan_json.targetOrderId : (live.target_order_id ?? null)
    if (revision !== i.target_revision && (stage === 'before_capture' || (live.target_order_id ?? null) !== target)) {
      changed()
    }
    const state = await d4uInvoicePaymentState(this.pool, live, false)
    const paid = !['unpaid', 'failed'].includes(state.status)
    if (
      paid &&
      !(
        stage === 'posting' &&
        state.status === 'paid' &&
        live.paid_intent_id === i.id &&
        (await invoiceSettledFact(this.pool, i.id))?.source_session === i.intent_no
      )
    ) {
      changed()
    }
    return live
  }

  private async checkLegacy(i: Intent, stage: 'before_capture' | 'posting'): Promise<{ order_id: string }> {
    // Any legacy invoice intent that already persisted a Medusa posting_session_id
    // stays permanently pinned to the 165 container so worker 69 never poisons it.
    if (i.posting_session_id) {
      throw new LegacyInvoicePostLocallyRequiredError(
        'Legacy invoice with active posting_session_id must complete on backend container',
      )
    }
    const directState = await detectExistingDirectSettlementPg(this.pool, i)
    if (directState === 'conflict') changed()
    if (directState !== 'self' && !isUnifiedInvoiceDirectSettleLegacyEnabled(this.env)) {
      throw new LegacyInvoicePostLocallyRequiredError()
    }

    const { pgRow, legacyRow: doc } = await this.loadDualStorage(i.target_display_ref)
    if (pgRow || !doc) changed()

    const order = await loadLegacyInvoiceOrderSnapshotPg(this.pool, doc.order_id)
    const collection =
      doc.payment_collection_id &&
      order?.payment_collections?.find((entry: any) => entry.id === doc.payment_collection_id)
    if (!order || order.id !== doc.order_id || (doc.payment_collection_id && !collection)) {
      changed()
    }
    const { rows: boundaryRows } = await this.pool.query(
      `SELECT o.id, o.metadata,
              EXISTS(SELECT 1 FROM d4u_custom_order c WHERE c.medusa_order_id = o.id) AS linked,
              EXISTS(SELECT 1 FROM d4u_order_action a WHERE a.order_id = o.id AND a.business_env = $2
                AND (a.state IN ('running','uncertain')
                  OR (a.action = 'refund' AND a.state = 'applied' AND a.result->>'status' = 'pending'))) AS busy
         FROM "order" o
        WHERE o.id = $1 AND o.deleted_at IS NULL`,
      [doc.order_id, businessEnvironment()],
    )
    if (
      boundaryRows.length !== 1 ||
      boundaryRows.some(o => o.busy || o.linked || isCustomNativeOrder(o.metadata))
    ) {
      changed()
    }

    if (doc.created_by === 'api:woo-bill') {
      const {
        rows: [legacyWoo],
      } = await this.pool.query<{ payload: Record<string, any> }>(
        `SELECT payload FROM d4u_content_record WHERE key = $1 AND deleted_at IS NULL`,
        ['order:' + String(doc.display_id)],
      )
      order.legacy_status = legacyWoo ? legacyPaymentStatus(legacyWoo.payload) : 'on_hold'
    }

    const keys = (collection?.payment_sessions ?? []).map(invoiceAttemptKey).filter(Boolean)
    order.invoice_receipts = {}
    if (keys.length) {
      const {
        rows: [table],
      } = await this.pool.query<{ ready: boolean }>(
        "SELECT to_regclass('d4u_content_record') IS NOT NULL AS ready",
      )
      if (table?.ready) {
        const { rows } = await this.pool.query<{ key: string; payload: Record<string, any> }>(
          'SELECT key, payload FROM d4u_content_record WHERE key = ANY($1::text[]) AND deleted_at IS NULL',
          [keys],
        )
        order.invoice_receipts = Object.fromEntries(rows.map(row => [row.key, row.payload]))
      }
    }
    await attachLegacyDirectSettlement(this.pool, order, doc)

    const cents = Number(minorUnits(doc.amount))
    const orderCurrency = String(order.currency_code ?? '').toLowerCase()
    const docCurrency = String(doc.currency_code ?? '').toLowerCase()
    const colCurrency = String(collection?.currency_code ?? '').toLowerCase()
    if (
      order.metadata?.is_invoice !== true ||
      String(doc.display_id) !== String(order.display_id) ||
      orderCurrency !== docCurrency ||
      minorUnits(order.total) !== BigInt(cents) ||
      !collection ||
      minorUnits(collection.amount) !== BigInt(cents) ||
      colCurrency !== orderCurrency
    ) {
      changed()
    }

    if (
      order.payment_collections.some(
        (c: any) =>
          Number(c.captured_amount) > 0 &&
          (c.id !== collection.id ||
            minorUnits(c.captured_amount) !== BigInt(cents) ||
            Number(c.refunded_amount) > 0),
      )
    ) {
      changed()
    }

    const paymentVersion = Number(doc.payment_version ?? 0)
    if (
      order.id !== i.target_id ||
      String(doc.display_id) !== i.target_display_ref ||
      collection.id !== i.plan_json.collection ||
      cents !== Number(i.amount_cents) ||
      docCurrency !== i.currency_code ||
      (order.customer_id ?? null) !== i.customer_id ||
      (order.email ?? null) !== i.owner_email ||
      paymentVersion !== Number(i.plan_json.paymentVersion ?? 0)
    ) {
      changed()
    }

    const revision = sha256(
      JSON.stringify([
        String(doc.display_id),
        cents,
        docCurrency,
        paymentVersion,
        doc.contact_version ?? 0,
        doc.target_order_id ?? null,
      ]),
    )
    const nativeTargetOrderId = order.metadata?.target_order_id ?? null
    const target = 'targetOrderId' in i.plan_json ? i.plan_json.targetOrderId : nativeTargetOrderId
    if (revision !== i.target_revision && (stage === 'before_capture' || (doc.target_order_id ?? null) !== target)) {
      changed()
    }

    const sanitized: Parameters<typeof invoicePaymentState>[0] = {
      ...doc,
      amount: Number(doc.amount),
      installment_return_session_id: null,
      klarna_return_session_id: null,
    }
    const status = invoicePaymentState(sanitized, order as Parameters<typeof invoicePaymentState>[1]).status
    const paid = !['unpaid', 'failed'].includes(status)
    if (paid) {
      if (
        stage === 'posting' &&
        status === 'paid' &&
        !i.posting_session_id &&
        (await legacyInvoiceSettledFact(this.pool, i.id, i.target_id))?.source_session === i.intent_no
      ) {
        return { order_id: order.id }
      }
      changed()
    }

    if (directState === 'self' && stage !== 'posting') changed()
    return { order_id: order.id }
  }

  async validate(i: Intent): Promise<void> {
    if (isD4uInvoiceId(i.target_id)) {
      await this.checkD4u(i, 'before_capture')
      return
    }
    await this.checkLegacy(i, 'before_capture')
  }

  async fulfill(i: Intent) {
    if (isD4uInvoiceId(i.target_id)) {
      const rec = await this.checkD4u(i, 'posting')
      return fulfillD4uInvoicePg(this.pool, i, rec)
    }
    const rec = await this.checkLegacy(i, 'posting')
    return fulfillLegacyInvoiceDirectPg(this.pool, i, rec)
  }
}
