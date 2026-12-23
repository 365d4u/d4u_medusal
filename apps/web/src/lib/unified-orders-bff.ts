import {
  parseStoreUnifiedOrderQuery,
  storeUnifiedOrderId,
} from '../../../../packages/contracts/src/store-unified-orders.ts'
import { AccountInputError } from '../../../../packages/contracts/src/account.ts'
import {
  executeAuthenticatedMedusa,
  jsonBffResponse,
  STUDIO_PRODUCTS_TIMEOUT_MS,
  type BffRuntimeOptions,
} from './bff-auth.ts'

const ALLOWED_LIST_QUERY_KEYS = new Set([
  'limit',
  'offset',
  'fulfillment_mode',
  'q',
])

const PRIVATE_NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store',
} as const

function invalidUnifiedOrderQuery(
  message = 'Invalid order query parameters.'
): Response {
  return jsonBffResponse(
    {
      code: 'INVALID_ORDER_QUERY',
      message,
    },
    {
      status: 400,
      extraHeaders: PRIVATE_NO_STORE_HEADERS,
    }
  )
}

export function validateUnifiedOrderId(
  value: string | undefined | null
): { ok: true; value: string } | { ok: false; response: Response } {
  const raw = typeof value === 'string' ? value : ''
  if (!raw || raw.includes('..') || !storeUnifiedOrderId.test(raw)) {
    return {
      ok: false,
      response: invalidUnifiedOrderQuery('Invalid order ID.'),
    }
  }
  return { ok: true, value: raw }
}

export function parseUnifiedOrdersListQuery(
  searchParams: URLSearchParams
): { ok: true; queryString: string } | { ok: false; response: Response } {
  const rawInput: Record<string, string> = {}
  const seen = new Set<string>()

  for (const [key, value] of searchParams.entries()) {
    if (!ALLOWED_LIST_QUERY_KEYS.has(key) || seen.has(key)) {
      return {
        ok: false,
        response: invalidUnifiedOrderQuery(
          `Unsupported or duplicate query parameter: ${key}`
        ),
      }
    }
    seen.add(key)
    rawInput[key] = value
  }

  try {
    const parsed = parseStoreUnifiedOrderQuery(rawInput)
    const out = new URLSearchParams()
    if (parsed.limit !== undefined) out.set('limit', String(parsed.limit))
    if (parsed.offset !== undefined) out.set('offset', String(parsed.offset))
    if (parsed.fulfillment_mode !== undefined) {
      out.set('fulfillment_mode', parsed.fulfillment_mode)
    }
    if (parsed.q !== undefined) out.set('q', parsed.q)
    const qs = out.toString()
    return { ok: true, queryString: qs ? `?${qs}` : '' }
  } catch (err) {
    if (err instanceof AccountInputError) {
      return { ok: false, response: invalidUnifiedOrderQuery(err.message) }
    }
    return { ok: false, response: invalidUnifiedOrderQuery() }
  }
}

export async function handleUnifiedOrdersList(
  request: Request,
  runtime: BffRuntimeOptions = {}
): Promise<Response> {
  if (request.method.toUpperCase() !== 'GET') {
    return jsonBffResponse(
      { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' },
      {
        status: 405,
        extraHeaders: { ...PRIVATE_NO_STORE_HEADERS, Allow: 'GET' },
      }
    )
  }

  const parsedQuery = parseUnifiedOrdersListQuery(
    new URL(request.url).searchParams
  )
  if (!parsedQuery.ok) return parsedQuery.response

  const result = await executeAuthenticatedMedusa(request, {
    method: 'GET',
    timeoutMs: runtime.timeoutMs ?? STUDIO_PRODUCTS_TIMEOUT_MS,
    upstreamPath: `/store/account/orders/unified${parsedQuery.queryString}`,
    ...runtime,
  })

  return jsonBffResponse(result.body, {
    status: result.status,
    setCookies: result.setCookies,
    extraHeaders: {
      ...PRIVATE_NO_STORE_HEADERS,
      ...(result.retryAfter ? { 'Retry-After': result.retryAfter } : {}),
    },
  })
}

export async function handleUnifiedOrderDetail(
  request: Request,
  rawId: string | undefined,
  runtime: BffRuntimeOptions = {}
): Promise<Response> {
  if (request.method.toUpperCase() !== 'GET') {
    return jsonBffResponse(
      { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' },
      {
        status: 405,
        extraHeaders: { ...PRIVATE_NO_STORE_HEADERS, Allow: 'GET' },
      }
    )
  }

  const url = new URL(request.url)
  if (Array.from(url.searchParams.keys()).length > 0) {
    return invalidUnifiedOrderQuery('Unexpected query parameters.')
  }

  const validatedId = validateUnifiedOrderId(rawId)
  if (!validatedId.ok) return validatedId.response

  const result = await executeAuthenticatedMedusa(request, {
    method: 'GET',
    timeoutMs: runtime.timeoutMs ?? STUDIO_PRODUCTS_TIMEOUT_MS,
    upstreamPath: `/store/account/orders/unified/${encodeURIComponent(validatedId.value)}`,
    ...runtime,
  })

  return jsonBffResponse(result.body, {
    status: result.status,
    setCookies: result.setCookies,
    extraHeaders: {
      ...PRIVATE_NO_STORE_HEADERS,
      ...(result.retryAfter ? { 'Retry-After': result.retryAfter } : {}),
    },
  })
}
