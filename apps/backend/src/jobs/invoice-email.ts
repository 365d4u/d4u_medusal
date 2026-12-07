import type { MedusaContainer } from '@medusajs/framework/types'
import { reconcileInvoiceEmails } from '../lib/invoice-email'
export default async function run(container:MedusaContainer){await reconcileInvoiceEmails(container)}
export const config={name:'d4u-invoice-email',schedule:'* * * * *'}
