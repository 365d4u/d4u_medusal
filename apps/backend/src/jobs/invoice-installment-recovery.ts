import type { MedusaContainer } from '@medusajs/framework/types'
import { pollOceanSessions, retryInvoicePosting } from '../modules/oceanpayment/reconcile'
import { completeInvoicePayment } from '../lib/invoices'
import { recoverInstallmentInvoices } from '../lib/invoice-installment-recovery'

/**
 * Explicit runtime retirement switch for the legacy Medusa `payment_session`
 * installment recovery job (`d4u-invoice-installment-recovery`).
 *
 * Strictly defaults to `true` so existing legacy installment fallback continues
 * unchanged until all write channels cut over to `d4u_invoice` and 48h pass
 * with zero active legacy installment sessions. Setting
 * `LEGACY_INVOICE_INSTALLMENT_RECOVERY_ENABLED=false` or `0` silences this job
 * without requiring a release.
 */
export function legacyInvoiceInstallmentRecoveryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.LEGACY_INVOICE_INSTALLMENT_RECOVERY_ENABLED ?? '').trim().toLowerCase()
  return raw !== 'false' && raw !== '0'
}

export default async function run(container: MedusaContainer) {
  if (!legacyInvoiceInstallmentRecoveryEnabled()) return
  const post = async (record: any) => {
    await completeInvoicePayment(container, record)
  }
  await retryInvoicePosting(post)
  await pollOceanSessions('invoice', post)
  await recoverInstallmentInvoices(container)
}

export const config = { name: 'd4u-invoice-installment-recovery', schedule: '*/2 * * * *' }
