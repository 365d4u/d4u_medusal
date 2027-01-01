import { readBoundedJson } from './bounded-json.ts'
import type { PaymentCardChannel, PaymentCardPolicy } from './store-api.ts'
import { resolveStorefrontUpstreamConfig } from './storefront-api.ts'

const SAFE_HANDLE_SEGMENT = /^[A-Za-z0-9._-]{1,180}$/
const POLICY_FETCH_TIMEOUT_MS = 8_000
const MAX_POLICY_RESPONSE_BYTES = 64 * 1024

export function buildDepositCheckoutPath(handle: string): string | null {
  const trimmed = typeof handle === 'string' ? handle.trim() : ''
  if (!trimmed || !SAFE_HANDLE_SEGMENT.test(trimmed)) return null
  if (trimmed === '.' || trimmed === '..') return null
  return `/pay/deposit/${encodeURIComponent(trimmed)}`
}

export function matchesMaskedEmail(
  email: string | null | undefined,
  maskedEmail: string | null | undefined
): boolean {
  if (typeof email !== 'string' || typeof maskedEmail !== 'string') return false
  const normalized = email.trim().toLowerCase()
  const masked = maskedEmail.trim().toLowerCase()
  const at = normalized.lastIndexOf('@')
  if (at <= 0 || !masked) return false
  return `${normalized[0]}***${normalized.slice(at)}` === masked
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

const PROVIDER_ID_TO_CARD_CHANNEL: Record<string, PaymentCardChannel> = {
  pp_paypal_paypal: 'paypal_ppcp',
  pp_oceanpayment_oceanpayment: 'ocean_card',
  'pp_oceanpayment-applepay_oceanpayment': 'ocean_applepay',
  'pp_oceanpayment-klarna_oceanpayment': 'klarna',
  'pp_oceanpayment-afterpay_oceanpayment': 'afterpay',
}

const KNOWN_CARD_CHANNELS: readonly PaymentCardChannel[] = [
  'paypal_ppcp',
  'ocean_card',
  'ocean_applepay',
  'klarna',
  'afterpay',
]

function normalizeCardPolicyObject(
  candidate: Record<string, unknown>
): PaymentCardPolicy | null {
  if (!isObjectRecord(candidate.methods)) return null
  const methodsRec = candidate.methods
  const methods = {} as Record<PaymentCardChannel, { enabled: boolean }>
  for (const ch of KNOWN_CARD_CHANNELS) {
    const entry = methodsRec[ch]
    methods[ch] = {
      enabled: isObjectRecord(entry) && entry.enabled === true,
    }
  }
  const order: PaymentCardChannel[] = []
  if (Array.isArray(candidate.order)) {
    for (const item of candidate.order) {
      if (
        typeof item === 'string' &&
        (KNOWN_CARD_CHANNELS as readonly string[]).includes(item) &&
        !order.includes(item as PaymentCardChannel)
      ) {
        order.push(item as PaymentCardChannel)
      }
    }
  }
  const labels: Partial<Record<PaymentCardChannel, string>> = {}
  if (isObjectRecord(candidate.labels)) {
    for (const ch of KNOWN_CARD_CHANNELS) {
      const val = candidate.labels[ch]
      if (typeof val === 'string' && val.trim()) {
        labels[ch] = val.trim()
      }
    }
  }
  const oceanRec = isObjectRecord(candidate.ocean) ? candidate.ocean : {}
  const oceanSandbox = candidate.ocean_sandbox !== false
  const applePayHosted = candidate.applepay_hosted === true
  const embeddedRec = isObjectRecord(candidate.ocean_embedded)
    ? candidate.ocean_embedded
    : null
  const threshold = Number(oceanRec.threshold)

  return {
    methods,
    ...(order.length ? { order } : {}),
    ...(Object.keys(labels).length ? { labels } : {}),
    ...(embeddedRec
      ? {
          ocean_embedded: {
            enabled: embeddedRec.enabled === true,
            applepay_enabled: embeddedRec.applepay_enabled === true,
            sandbox:
              typeof embeddedRec.sandbox === 'boolean'
                ? embeddedRec.sandbox
                : oceanSandbox,
          },
        }
      : {}),
    applepay_hosted: applePayHosted,
    ocean_sandbox: oceanSandbox,
    ocean: {
      enabled: false,
      threshold: Number.isFinite(threshold) && threshold > 0 ? threshold : 0,
      currency:
        typeof oceanRec.currency === 'string' && oceanRec.currency.trim()
          ? oceanRec.currency.trim().toLowerCase()
          : 'usd',
    },
    installment_currencies: Array.isArray(candidate.installment_currencies)
      ? candidate.installment_currencies.filter(
          (v): v is string => typeof v === 'string' && Boolean(v.trim())
        )
      : ['USD'],
    installment_countries: Array.isArray(candidate.installment_countries)
      ? candidate.installment_countries.filter(
          (v): v is string => typeof v === 'string' && Boolean(v.trim())
        )
      : ['US'],
  }
}

/**
 * Converts `GET /store/payment-policy` (`checkoutPaymentSettings`) into the
 * `PaymentCardPolicy` shape expected by `CardCheckoutClient` & `PaymentMethodSelector`.
 */
export function deriveDepositCardPolicy(raw: unknown): PaymentCardPolicy | null {
  if (!isObjectRecord(raw)) return null
  if (isObjectRecord(raw.card_policy)) {
    const direct = normalizeCardPolicyObject(raw.card_policy)
    if (direct) return direct
  }
  if (!Array.isArray(raw.methods)) return null

  const enabledMethodIds = new Set<string>()
  const order: PaymentCardChannel[] = []
  const labels: Partial<Record<PaymentCardChannel, string>> = {}
  for (const entry of raw.methods) {
    if (!isObjectRecord(entry) || typeof entry.id !== 'string') continue
    if (entry.enabled === true) {
      enabledMethodIds.add(entry.id)
    }
    const ch = PROVIDER_ID_TO_CARD_CHANNEL[entry.id]
    if (ch) {
      if (!order.includes(ch)) order.push(ch)
      if (typeof entry.label === 'string' && entry.label.trim()) {
        labels[ch] = entry.label.trim()
      }
    }
  }
  for (const ch of KNOWN_CARD_CHANNELS) {
    if (!order.includes(ch)) order.push(ch)
  }

  const oceanSandbox = raw.ocean_sandbox !== false
  const applePayHosted = raw.applepay_hosted === true
  const embedded = isObjectRecord(raw.ocean_embedded) ? raw.ocean_embedded : null
  const paypalEnabled = enabledMethodIds.has('pp_paypal_paypal')
  const cardEnabled = enabledMethodIds.has('pp_oceanpayment_oceanpayment')
  const applePayEnabled =
    raw.applepay_enabled === true &&
    enabledMethodIds.has('pp_oceanpayment-applepay_oceanpayment')
  const klarnaEnabled = enabledMethodIds.has(
    'pp_oceanpayment-klarna_oceanpayment'
  )
  const afterpayEnabled = enabledMethodIds.has(
    'pp_oceanpayment-afterpay_oceanpayment'
  )

  const oceanRec = isObjectRecord(raw.ocean) ? raw.ocean : {}
  const threshold = Number(oceanRec.threshold)

  return {
    methods: {
      paypal_ppcp: { enabled: paypalEnabled },
      ocean_card: { enabled: cardEnabled },
      ocean_applepay: { enabled: applePayEnabled },
      klarna: { enabled: klarnaEnabled },
      afterpay: { enabled: afterpayEnabled },
    },
    order,
    ...(Object.keys(labels).length ? { labels } : {}),
    ocean_embedded: {
      enabled: cardEnabled && embedded?.enabled === true,
      applepay_enabled: applePayEnabled && !applePayHosted && embedded?.applepay_enabled === true,
      sandbox: oceanSandbox,
    },
    applepay_hosted: applePayHosted,
    ocean_sandbox: oceanSandbox,
    ocean: {
      enabled: false,
      threshold: Number.isFinite(threshold) && threshold > 0 ? threshold : 0,
      currency:
        typeof oceanRec.currency === 'string' && oceanRec.currency.trim()
          ? oceanRec.currency.trim().toLowerCase()
          : 'usd',
    },
    installment_currencies: ['USD'],
    installment_countries: ['US'],
  }
}

export async function fetchDepositCardPolicy(options?: {
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  timeoutMs?: number
}): Promise<PaymentCardPolicy | null> {
  const config = resolveStorefrontUpstreamConfig(options?.env)
  if (!config) return null
  const fetchImpl = options?.fetchImpl ?? fetch
  const timeoutMs =
    typeof options?.timeoutMs === 'number' &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : POLICY_FETCH_TIMEOUT_MS

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  if (typeof timer.unref === 'function') {
    timer.unref()
  }

  try {
    const response = await fetchImpl(`${config.backendUrl}/store/payment-policy`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-publishable-api-key': config.publishableKey,
      },
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
    })
    if (!response.ok) return null
    const body = await readBoundedJson(response, MAX_POLICY_RESPONSE_BYTES, {
      signal: controller.signal,
      isTimedOut: () => timedOut,
    })
    return deriveDepositCardPolicy(body)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
