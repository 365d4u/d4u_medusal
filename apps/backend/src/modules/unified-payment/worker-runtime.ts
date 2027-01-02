import type { Pool } from 'pg'
import {
  isCustomNativeAnchorEnabled,
  pgCustomizationRuntime,
} from '../../adapters/pg-customization-acl'
import { isUnifiedInvoiceDirectSettleLegacyEnabled } from '../../lib/invoice-pg'
import { enqueuePaidOrder } from '../../lib/paid-notifications'
import { trackDirectSettledInvoice } from '../../lib/tracking/native'
import type { UnifiedTargetType } from '../../shared/contracts'
import { projectPaidOrder } from '../customer-account/paid-order-projection'
import { CustomCardAdapter } from './adapters/custom-card'
import { WorkerInvoiceAdapter } from './adapters/invoice-pg-fulfill'
import { UnifiedPaymentCore } from './core'
import { UnifiedPspGateway } from './gateway'
import { isCustom } from './types'

export const NON_CART_UNIFIED_TARGET_TYPES: readonly UnifiedTargetType[] = [
  'invoice',
  'payment_card',
  'custom_order',
] as const

/**
 * Controls whether Worker 69 runs `customization.payment_recovery`.
 * Strictly defaults to `false` (165 job retains full ownership until enabled).
 */
export function workerCustomPaymentRecoveryEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = (env.WORKER_CUSTOM_PAYMENT_RECOVERY_ENABLED ?? '').trim().toLowerCase()
  return raw === 'true' || raw === '1'
}

/**
 * Controls whether Worker 69 runs `unified_payment.recovery_non_cart` and
 * `unified_payment.expiry_non_cart` (strictly non-cart targets only).
 * Strictly defaults to `false` (165 jobs retain full ownership until enabled).
 */
export function workerUnifiedNonCartSweepEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = (env.WORKER_UNIFIED_NON_CART_SWEEP_ENABLED ?? '').trim().toLowerCase()
  return raw === 'true' || raw === '1'
}

/**
 * Pure PostgreSQL `UnifiedPaymentCore` for Worker 69 (zero `@medusajs/*`, zero `CartCheckoutAdapter`).
 */
export function workerPaymentCore(
  pool: Pool,
  env: NodeJS.ProcessEnv = process.env,
): UnifiedPaymentCore {
  const secret = env.COOKIE_SECRET || env.JWT_SECRET || ''
  return new UnifiedPaymentCore({
    pool,
    secret,
    gateway: new UnifiedPspGateway(undefined),
    adapter(type) {
      if (type === 'cart') {
        throw new Error('CartCheckoutAdapter is forbidden in worker 69')
      }
      if (type === 'invoice') {
        return new WorkerInvoiceAdapter(pool, env)
      }
      return new CustomCardAdapter(pgCustomizationRuntime({ pool, env }))
    },
    async publish(i) {
      const custom = isCustom(i.target_type)
      const work: Promise<unknown>[] = []
      if (env.PAID_ORDER_PROJECTION_ENABLED === 'true') {
        work.push(
          projectPaidOrder(custom ? 'intent' : 'order', custom ? i.id : i.fulfilled_order_id!, {
            db: pool,
          }),
        )
      }
      if (!custom && i.fulfilled_order_id) {
        work.push(enqueuePaidOrder(undefined, i.fulfilled_order_id, pool))
        if (i.target_type === 'invoice' && !i.posting_session_id) {
          const collectionId =
            typeof i.plan_json?.collection === 'string' && i.plan_json.collection
              ? i.plan_json.collection
              : null
          work.push(
            Promise.all([
              ...(collectionId
                ? [pool.query("SELECT pg_notify('d4u_invoice_payment', $1)", [collectionId])]
                : []),
              pool.query("SELECT pg_notify('d4u_invoice_payment', $1)", [i.fulfilled_order_id]),
            ]).catch(() => {}),
          )
          work.push(
            trackDirectSettledInvoice(pool, i.fulfilled_order_id).catch(() =>
              console.warn('Direct-settled invoice tracking deferred', i.id),
            ),
          )
        }
      }
      await Promise.all(work)
    },
  })
}

export async function runWorkerUnifiedNonCartSweep(
  pool: Pool,
  expiry: boolean,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const core = workerPaymentCore(pool, env)
  await core.sweep(expiry, {
    targetTypes: NON_CART_UNIFIED_TARGET_TYPES,
    excludePostedLegacyInvoices: true,
    excludeLegacyPostLocallyInvoices: !isUnifiedInvoiceDirectSettleLegacyEnabled(env),
    excludeDraftCustomIntents: isCustomNativeAnchorEnabled(env),
  })
}
