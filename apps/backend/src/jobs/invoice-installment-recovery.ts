import type { MedusaContainer } from '@medusajs/framework/types'
import { recoverInstallmentInvoices } from '../lib/invoice-installment-recovery'

export default async function run(container:MedusaContainer) {
  await recoverInstallmentInvoices(container)
}

export const config = {name:'d4u-invoice-installment-recovery',schedule:'*/2 * * * *'}
