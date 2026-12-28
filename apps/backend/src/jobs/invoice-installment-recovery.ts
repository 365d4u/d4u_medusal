import type { MedusaContainer } from '@medusajs/framework/types'
import { pollOceanSessions, retryInvoicePosting } from '../modules/oceanpayment/reconcile'
import { completeInvoicePayment } from '../lib/invoices'
import { recoverInstallmentInvoices } from '../lib/invoice-installment-recovery'

export default async function run(container:MedusaContainer) {
  const post=async (record:any)=>{await completeInvoicePayment(container,record)}
  await retryInvoicePosting(post)
  await pollOceanSessions('invoice',post)
  await recoverInstallmentInvoices(container)
}

export const config = {name:'d4u-invoice-installment-recovery',schedule:'*/2 * * * *'}
