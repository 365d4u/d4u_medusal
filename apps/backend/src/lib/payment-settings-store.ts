import { availablePlans, installmentProvider } from '../modules/oceanpayment/installments'
import { database } from '../modules/payment-shared/security'
import {
  isStorePaymentMethodId,
  STORE_PAYMENT_METHODS,
  storePaymentMethodById,
} from '../shared/contracts/payment-methods'
import { contentRecord } from './content-record-store'
import { connectionAvailability, paymentConnections } from './payment-connections'
import { oceanPolicy } from './payment-policy'

export const PAYMENT_METHODS = STORE_PAYMENT_METHODS.map(({ id, defaultLabel }) => ({
  id,
  label: defaultLabel,
}))

export function normalizeStoredPaymentMethods(rawMethods: unknown) {
  const normalized: Array<{ id: string; label: string; enabled: boolean }> = []
  const seen = new Set<string>()
  if (Array.isArray(rawMethods)) {
    for (const item of rawMethods) {
      if (!item || typeof item !== 'object') continue
      const rec = item as { id?: unknown; label?: unknown; enabled?: unknown }
      if (!isStorePaymentMethodId(rec.id) || seen.has(rec.id)) continue
      seen.add(rec.id)
      const def = storePaymentMethodById(rec.id)!
      const label =
        typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : def.defaultLabel
      normalized.push({ id: rec.id, label, enabled: rec.enabled !== false })
    }
  }
  for (const def of STORE_PAYMENT_METHODS) {
    if (!seen.has(def.id)) {
      normalized.push({ id: def.id, label: def.defaultLabel, enabled: true })
    }
  }
  return normalized
}

export async function paymentSettings(url?: string) {
  const saved = await contentRecord('settings:payments', url ? database(url) : undefined)
  if (saved)
    return {
      ...saved,
      methods: normalizeStoredPaymentMethods(saved.methods),
      ocean: { ...oceanPolicy(), ...saved.ocean, enabled: false },
    }
  return {
    revision: 0,
    methods: PAYMENT_METHODS.map(p => ({ ...p, enabled: true })),
    ocean: oceanPolicy(),
  }
}

export async function checkoutPaymentSettings(
  url?: string,
  connectionSnapshot = paymentConnections(url),
) {
  const [settings, connections] = await Promise.all([paymentSettings(url), connectionSnapshot])
  const available = connectionAvailability(connections) as Record<string, boolean>
  const planReadySet = new Set(availablePlans(connections.ocean).map(p => p.id))
  const methods = settings.methods.map((method: any) => ({
    ...method,
    enabled:
      method.enabled === true &&
      (installmentProvider(method.id)
        ? planReadySet.has(method.id)
        : available[method.id] === true),
  }))
  return {
    ...settings,
    methods,
    ocean_sandbox: connections.ocean.environment !== 'production',
    applepay_enabled: connections.applepay.enabled,
    applepay_hosted: process.env.OCEAN_APPLEPAY_MODE === 'hosted',
  }
}

export class PaymentMethodDisabledError extends Error {
  readonly __isMedusaError = true
  readonly type = 'invalid_data'
  readonly statusCode = 400
  constructor(message: string) {
    super(message)
    this.name = 'MedusaError'
  }
}

export async function assertMethodEnabled(provider: string, url?: string) {
  const settings = installmentProvider(provider)
    ? await checkoutPaymentSettings(url)
    : await paymentSettings(url)
  if (!settings.methods.some((m: any) => m.id === provider && m.enabled)) {
    throw new PaymentMethodDisabledError(
      'This payment method is no longer available. Please choose another method.',
    )
  }
  return settings
}
