import {
  jsonBffResponse,
  executeAuthenticatedMedusa,
  readJsonObjectBody,
  type ProxyAuthenticatedOptions,
  validateMutationRequest,
  type BffRuntimeOptions,
} from './bff-auth.ts'
import type { OrderCommand } from '../../../../packages/contracts/src/order-commands.ts'

export const ORDER_CENTER_ALLOWED_FILTERS = {
  order_kind: ['standard', 'custom', 'invoice'] as const,
  order_status: ['active', 'cancelled', 'completed', 'review'] as const,
  payment_status: ['unpaid', 'partial', 'settled', 'overpaid', 'review'] as const,
  refund_status: ['none', 'pending', 'partial', 'full', 'review'] as const,
  fulfillment_status: [
    'unfulfilled',
    'partially_fulfilled',
    'fulfilled',
    'partially_shipped',
    'shipped',
    'partially_delivered',
    'delivered',
    'design',
    'production',
    'ready_to_ship',
    'manual',
    'review',
  ] as const,
} as const

export const CUSTOMER_ALLOWED_ORDER_ACTIONS = [
  'confirm_quote',
  'review_artifact',
  'pay',
] as const

const STAFF_ONLY_ORDER_ACTIONS = new Set([
  'propose_quote',
  'void_quote',
  'record_payment',
  'refund',
  'cancel',
  'set_address',
  'verify_address',
  'fulfill',
  'ship',
  'complete',
])

const ORDER_CENTER_LIST_ALLOWED_QUERY_KEYS = new Set([
  'order_kind',
  'q',
  'order_status',
  'payment_status',
  'refund_status',
  'fulfillment_status',
  'currency_code',
  'limit',
  'offset',
])

const ORDER_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/
const VERSION_HEX_PATTERN = /^[a-f0-9]{64}$/
const IDEMPOTENCY_KEY_PATTERN = /^[a-zA-Z0-9_.:-]{1,128}$/
const CURRENCY_CODE_PATTERN = /^[a-z]{3}$/
const COUNTRY_CODE_PATTERN = /^[a-z]{2}$/
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/

function invalidOrderQuery(message = 'Invalid order filter or pagination'): Response {
  return jsonBffResponse(
    {
      code: 'INVALID_ORDER_QUERY',
      message,
    },
    { status: 400 }
  )
}

function invalidOrderAction(message = 'Invalid order action'): Response {
  return jsonBffResponse(
    {
      code: 'INVALID_ORDER_ACTION',
      message,
    },
    { status: 400 }
  )
}

function isCleanContractString(value: unknown, maxLength = 256): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    value.trim() === value &&
    !CONTROL_CHAR_PATTERN.test(value)
  )
}

function isSafePositiveInt(value: unknown, min = 1): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min
}

export function validateOrderCenterOrderId(
  value: string | undefined | null
): { ok: true; value: string } | { ok: false; response: Response } {
  const raw = typeof value === 'string' ? value : ''
  if (
    !raw ||
    raw.length > 128 ||
    raw.includes('..') ||
    !ORDER_ID_PATTERN.test(raw)
  ) {
    return {
      ok: false,
      response: invalidOrderQuery('Invalid order ID'),
    }
  }
  return { ok: true, value: raw }
}

export function parseOrderCenterListQuery(
  searchParams: URLSearchParams
): { ok: true; queryString: string } | { ok: false; response: Response } {
  const out = new URLSearchParams()
  const seen = new Set<string>()

  for (const [key, raw] of searchParams.entries()) {
    if (!ORDER_CENTER_LIST_ALLOWED_QUERY_KEYS.has(key)) {
      return {
        ok: false,
        response: invalidOrderQuery(`Unsupported query parameter: ${key}`),
      }
    }
    if (seen.has(key)) {
      return {
        ok: false,
        response: invalidOrderQuery(`Duplicate query parameter: ${key}`),
      }
    }
    seen.add(key)

    const trimmed = raw.trim()
    if (!trimmed) {
      return {
        ok: false,
        response: invalidOrderQuery(`Invalid ${key}`),
      }
    }

    if (key === 'limit' || key === 'offset') {
      if (!/^\d{1,10}$/.test(trimmed)) {
        return { ok: false, response: invalidOrderQuery(`Invalid ${key}`) }
      }
      const num = Number(trimmed)
      if (
        !Number.isSafeInteger(num) ||
        num > (key === 'limit' ? 100 : 2_147_483_647) ||
        (key === 'limit' && num < 1)
      ) {
        return { ok: false, response: invalidOrderQuery(`Invalid ${key}`) }
      }
      out.set(key, String(num))
      continue
    }

    if (key === 'q') {
      if (trimmed.length > 128 || CONTROL_CHAR_PATTERN.test(raw)) {
        return { ok: false, response: invalidOrderQuery('Invalid search query') }
      }
      out.set('q', trimmed)
      continue
    }

    if (key === 'currency_code') {
      if (!/^[a-z]{3}$/i.test(trimmed)) {
        return { ok: false, response: invalidOrderQuery('Invalid currency_code') }
      }
      out.set('currency_code', trimmed.toLowerCase())
      continue
    }

    const allowedValues =
      ORDER_CENTER_ALLOWED_FILTERS[
        key as keyof typeof ORDER_CENTER_ALLOWED_FILTERS
      ] as readonly string[]
    if (!allowedValues || !allowedValues.includes(trimmed)) {
      return { ok: false, response: invalidOrderQuery(`Invalid ${key}`) }
    }
    out.set(key, trimmed)
  }

  const qs = out.toString()
  return { ok: true, queryString: qs ? `?${qs}` : '' }
}

function validateBillingAddressPayload(
  raw: unknown
): { ok: true; value: Record<string, string> } | { ok: false; response: Response } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, response: invalidOrderAction('Invalid billing_address') }
  }
  const obj = raw as Record<string, unknown>
  const required = [
    'first_name',
    'last_name',
    'address_1',
    'city',
    'country_code',
    'postal_code',
    'phone',
  ] as const
  const optional = ['address_2', 'province'] as const
  const allowed = new Set<string>([...required, ...optional])

  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return {
        ok: false,
        response: invalidOrderAction(`Unsupported billing_address field: ${key}`),
      }
    }
  }

  const clean: Record<string, string> = {}
  for (const key of required) {
    const val = obj[key]
    if (!isCleanContractString(val)) {
      return {
        ok: false,
        response: invalidOrderAction(`Invalid billing_address.${key}`),
      }
    }
    clean[key] = val
  }
  if (!COUNTRY_CODE_PATTERN.test(clean.country_code)) {
    return {
      ok: false,
      response: invalidOrderAction('billing_address.country_code must be a 2-letter lowercase ISO code'),
    }
  }
  for (const key of optional) {
    if (obj[key] !== undefined) {
      if (!isCleanContractString(obj[key])) {
        return {
          ok: false,
          response: invalidOrderAction(`Invalid billing_address.${key}`),
        }
      }
      clean[key] = obj[key]
    }
  }
  return { ok: true, value: clean }
}

export function validateCustomerOrderActionPayload(
  rawBody: Record<string, unknown>
):
  | { ok: true; payload: Extract<OrderCommand, { action: 'confirm_quote' | 'review_artifact' | 'pay' }> }
  | { ok: false; response: Response } {
  const action = rawBody.action
  if (!isCleanContractString(action)) {
    return { ok: false, response: invalidOrderAction('Missing or invalid action') }
  }

  if (STAFF_ONLY_ORDER_ACTIONS.has(action)) {
    return {
      ok: false,
      response: jsonBffResponse(
        {
          code: 'ORDER_ACCESS_DENIED',
          message: 'This action is not permitted for customer accounts.',
        },
        { status: 403 }
      ),
    }
  }

  if (
    action !== 'confirm_quote' &&
    action !== 'review_artifact' &&
    action !== 'pay'
  ) {
    return { ok: false, response: invalidOrderAction(`Unsupported action: ${action}`) }
  }

  const version = rawBody.version
  if (typeof version !== 'string' || !VERSION_HEX_PATTERN.test(version)) {
    return { ok: false, response: invalidOrderAction('Invalid order version') }
  }

  const idempotencyKey = rawBody.idempotency_key
  if (
    typeof idempotencyKey !== 'string' ||
    !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)
  ) {
    return { ok: false, response: invalidOrderAction('Invalid idempotency_key') }
  }

  if (action === 'confirm_quote') {
    const allowed = new Set(['action', 'version', 'idempotency_key', 'revision', 'evidence'])
    for (const key of Object.keys(rawBody)) {
      if (!allowed.has(key)) {
        return { ok: false, response: invalidOrderAction(`Unsupported field: ${key}`) }
      }
    }
    if (!isSafePositiveInt(rawBody.revision, 1)) {
      return { ok: false, response: invalidOrderAction('Invalid quote revision') }
    }
    if (rawBody.evidence !== undefined && !isCleanContractString(rawBody.evidence)) {
      return { ok: false, response: invalidOrderAction('Invalid evidence note') }
    }
    return {
      ok: true,
      payload: {
        action: 'confirm_quote',
        version,
        idempotency_key: idempotencyKey,
        revision: rawBody.revision,
        ...(typeof rawBody.evidence === 'string' ? { evidence: rawBody.evidence } : {}),
      },
    }
  }

  if (action === 'review_artifact') {
    const allowed = new Set([
      'action',
      'version',
      'idempotency_key',
      'artifact_id',
      'decision',
      'evidence',
    ])
    for (const key of Object.keys(rawBody)) {
      if (!allowed.has(key)) {
        return { ok: false, response: invalidOrderAction(`Unsupported field: ${key}`) }
      }
    }
    if (!isCleanContractString(rawBody.artifact_id)) {
      return { ok: false, response: invalidOrderAction('Invalid artifact_id') }
    }
    if (
      rawBody.decision !== 'approved' &&
      rawBody.decision !== 'revision_requested'
    ) {
      return { ok: false, response: invalidOrderAction('Invalid review decision') }
    }
    if (rawBody.evidence !== undefined && !isCleanContractString(rawBody.evidence)) {
      return { ok: false, response: invalidOrderAction('Invalid evidence note') }
    }
    return {
      ok: true,
      payload: {
        action: 'review_artifact',
        version,
        idempotency_key: idempotencyKey,
        artifact_id: rawBody.artifact_id,
        decision: rawBody.decision,
        ...(typeof rawBody.evidence === 'string' ? { evidence: rawBody.evidence } : {}),
      },
    }
  }

  // action === 'pay'
  const allowed = new Set([
    'action',
    'version',
    'idempotency_key',
    'amount_minor',
    'currency_code',
    'payment_provider',
    'return_path',
    'billing_address',
  ])
  for (const key of Object.keys(rawBody)) {
    if (!allowed.has(key)) {
      return { ok: false, response: invalidOrderAction(`Unsupported field: ${key}`) }
    }
  }
  if (!isSafePositiveInt(rawBody.amount_minor, 1)) {
    return { ok: false, response: invalidOrderAction('Invalid amount_minor') }
  }
  if (
    typeof rawBody.currency_code !== 'string' ||
    !CURRENCY_CODE_PATTERN.test(rawBody.currency_code)
  ) {
    return { ok: false, response: invalidOrderAction('Invalid currency_code') }
  }
  if (!isCleanContractString(rawBody.payment_provider)) {
    return { ok: false, response: invalidOrderAction('Invalid payment_provider') }
  }
  if (
    rawBody.return_path !== undefined &&
    (!isCleanContractString(rawBody.return_path) ||
      !rawBody.return_path.startsWith('/') ||
      rawBody.return_path.startsWith('//'))
  ) {
    return { ok: false, response: invalidOrderAction('Invalid return_path') }
  }

  let cleanBilling: Record<string, string> | undefined
  if (rawBody.billing_address !== undefined) {
    const billingResult = validateBillingAddressPayload(rawBody.billing_address)
    if (!billingResult.ok) return billingResult
    cleanBilling = billingResult.value
  }

  return {
    ok: true,
    payload: {
      action: 'pay',
      version,
      idempotency_key: idempotencyKey,
      amount_minor: rawBody.amount_minor,
      currency_code: rawBody.currency_code,
      payment_provider: rawBody.payment_provider,
      ...(typeof rawBody.return_path === 'string'
        ? { return_path: rawBody.return_path }
        : {}),
      ...(cleanBilling
        ? {
            billing_address: cleanBilling as Extract<
              OrderCommand,
              { action: 'pay' }
            >['billing_address'],
          }
        : {}),
    },
  }
}

async function proxyOrderCenter(
  request: Request,
  options: ProxyAuthenticatedOptions
): Promise<Response> {
  const { status, body, setCookies, retryAfter } = await executeAuthenticatedMedusa(request, options)
  // Apply the same public contract after a retry and when session refresh itself fails.
  const responseBody = status >= 500
    ? {
        code: body.code === 'ORDER_SOURCE_UNAVAILABLE'
          ? 'ORDER_SOURCE_UNAVAILABLE'
          : 'SERVICE_UNAVAILABLE',
        message: 'Orders are temporarily unavailable. Please try again in a moment.',
      }
    : body
  return jsonBffResponse(responseBody, {
    status,
    setCookies,
    extraHeaders: retryAfter ? { 'Retry-After': retryAfter } : undefined,
  })
}

export async function handleOrderCenterList(
  request: Request,
  runtime: BffRuntimeOptions = {}
): Promise<Response> {
  const url = new URL(request.url)
  const queryResult = parseOrderCenterListQuery(url.searchParams)
  if (!queryResult.ok) return queryResult.response

  return proxyOrderCenter(request, {
    method: 'GET',
    upstreamPath: `/store/order-center/orders${queryResult.queryString}`,
    ...runtime,
  })
}

export async function handleOrderCenterDetail(
  request: Request,
  params: { id?: string },
  runtime: BffRuntimeOptions = {}
): Promise<Response> {
  const url = new URL(request.url)
  if (Array.from(url.searchParams.keys()).length > 0) {
    return invalidOrderQuery('Expected an order ID only')
  }

  const idCheck = validateOrderCenterOrderId(params.id)
  if (!idCheck.ok) return idCheck.response

  return proxyOrderCenter(request, {
    method: 'GET',
    upstreamPath: `/store/order-center/orders/${encodeURIComponent(idCheck.value)}`,
    ...runtime,
  })
}

export async function handleOrderCenterAction(
  request: Request,
  params: { id?: string },
  runtime: BffRuntimeOptions = {}
): Promise<Response> {
  const csrfError = validateMutationRequest(request, {
    requireJson: true,
    env: runtime.env,
  })
  if (csrfError) return csrfError

  const url = new URL(request.url)
  if (Array.from(url.searchParams.keys()).length > 0) {
    return invalidOrderAction('Unexpected query parameters')
  }

  const idCheck = validateOrderCenterOrderId(params.id)
  if (!idCheck.ok) return idCheck.response

  // Classify staff actions before applying each customer command's field whitelist.
  const parsedBody = await readJsonObjectBody(request)
  if (!parsedBody.ok) return parsedBody.response

  const validated = validateCustomerOrderActionPayload(parsedBody.body)
  if (!validated.ok) return validated.response

  return proxyOrderCenter(request, {
    method: 'POST',
    upstreamPath: `/store/order-center/orders/${encodeURIComponent(idCheck.value)}/actions`,
    body: validated.payload as unknown as Record<string, unknown>,
    ...runtime,
  })
}
