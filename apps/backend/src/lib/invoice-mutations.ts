import type { MedusaResponse } from '@medusajs/framework/http'
import { MedusaError } from '@medusajs/framework/utils'
import { canPayInvoice, type InvoicePaymentState } from './invoice-payment-status'

const reason: Partial<Record<InvoicePaymentState['status'], string>> = {
  paid: 'This invoice has already been paid.',
  approved: 'The provider approved this payment. This invoice cannot be changed.',
  on_hold: 'Payment is awaiting confirmation. Wait for the payment outcome before changing this invoice.',
  refunded: 'This invoice has been refunded.',
  canceled: 'This invoice has been canceled.',
}

export function requireMutableInvoice(status: InvoicePaymentState['status']) {
  if (!canPayInvoice(status)) {
    throw new MedusaError(MedusaError.Types.CONFLICT, reason[status] ?? 'This invoice cannot be changed.',
      'INVOICE_' + status.toUpperCase())
  }
}

// Medusa replaces conflict details with a generic idempotency retry prompt.
// A closed invoice needs an actionable explanation instead.
export async function respondToInvoiceMutation(res: MedusaResponse, operation: Promise<unknown>, success = 200) {
  try {
    const result = await operation
    res.status(success).json(result)
  } catch (error) {
    if (!(error instanceof MedusaError && error.type === MedusaError.Types.CONFLICT && error.code?.startsWith('INVOICE_'))) throw error
    res.status(409).json({ type: error.type, code: error.code, message: error.message })
  }
}
