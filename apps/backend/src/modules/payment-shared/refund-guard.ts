import { CustomizationError } from '../customization/store'

export const AUTOMATIC_PSP_REFUND_DISABLED = 'AUTOMATIC_PSP_REFUND_DISABLED'

export function denyAutomaticRefund(): never {
  throw new CustomizationError(403, AUTOMATIC_PSP_REFUND_DISABLED, AUTOMATIC_PSP_REFUND_DISABLED)
}

interface Refund {
  session: string
  capture: string
  currency: string
  key: string
  amount: string
  total: string
  fullyRefunded: boolean
  previous: {id: string, amount: {value: string, currency_code: string}, status: string}[]
}

// Keep the old call boundary closed even for a replay. Historical guard rows
// are read directly by reconciliation and must never authorize another send.
export async function guardedPayPalRefund(_url: string, _refund: Refund, _send: (requestId: string)=>Promise<unknown>): Promise<never> {
  denyAutomaticRefund()
}
