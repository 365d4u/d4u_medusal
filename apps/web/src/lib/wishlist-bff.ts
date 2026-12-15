import {
  executeAuthenticatedMedusa,
  jsonBffResponse,
  readAllowedJsonBody,
  validateMutationRequest,
  validatePathId,
  type BffRuntimeOptions,
} from './bff-auth.ts'
import { hydrateWishlistProducts } from './catalog-api.ts'
import { normalizeFavoritesCount } from './format.ts'

/**
 * `GET /account/api/wishlist`:
 * Fetches the authenticated customer's saved product IDs via Phase 4B `bff-auth.ts`
 * (including single-flight refresh) and hydrates visible published catalog products.
 */
export async function handleWishlistGet(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const result = await executeAuthenticatedMedusa(request, {
    method: 'GET',
    upstreamPath: '/store/customers/me/wishlist',
    ...options,
  })

  if (result.status !== 200) {
    return jsonBffResponse(result.body, {
      status: result.status,
      setCookies: result.setCookies,
      extraHeaders: result.retryAfter
        ? { 'Retry-After': result.retryAfter }
        : undefined,
    })
  }

  const bodyRec =
    result.body && typeof result.body === 'object' && !Array.isArray(result.body)
      ? (result.body as Record<string, unknown>)
      : {}

  const ids = Array.isArray(bodyRec.ids)
    ? bodyRec.ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    : []

  const products =
    ids.length > 0
      ? await hydrateWishlistProducts(ids, {
          env: options.env,
          fetchImpl: options.fetchImpl,
          timeoutMs: options.timeoutMs,
        })
      : []

  return jsonBffResponse(
    {
      ids,
      products,
    },
    {
      status: 200,
      setCookies: result.setCookies,
    }
  )
}

/**
 * `POST /account/api/wishlist`:
 * Strict same-origin CSRF + JSON allowlist accepting either:
 * - `{ product_id: string, action?: "save" | "add" | "remove" | "toggle" }`
 * - `{ action: "share" }` (create 7-day share link `{ token, expires_at }`)
 */
export async function handleWishlistPost(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const csrfRejection = validateMutationRequest(request, {
    requireJson: true,
    env: options.env,
  })
  if (csrfRejection) return csrfRejection

  const bodyResult = await readAllowedJsonBody(request, ['product_id', 'action'])
  if (!bodyResult.ok) return bodyResult.response

  const { product_id, action } = bodyResult.body
  const hasProductId = product_id !== undefined
  const hasAction = action !== undefined

  if (!hasProductId && !hasAction) {
    return jsonBffResponse(
      {
        code: 'INVALID_INPUT',
        message: 'Provide either product_id or action: "share".',
      },
      { status: 400 }
    )
  }

  let upstreamBody: Record<string, unknown>

  if (!hasProductId) {
    if (action !== 'share') {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Unsupported wishlist action.' },
        { status: 400 }
      )
    }
    upstreamBody = { action: 'share' }
  } else {
    const validId = validatePathId(
      typeof product_id === 'string' ? product_id : '',
      'product_id'
    )
    if (!validId.ok) return validId.response

    if (hasAction) {
      if (
        action !== 'save' &&
        action !== 'add' &&
        action !== 'remove' &&
        action !== 'toggle'
      ) {
        return jsonBffResponse(
          { code: 'INVALID_INPUT', message: 'Unsupported wishlist action.' },
          { status: 400 }
        )
      }
      upstreamBody = { product_id: validId.value, action }
    } else {
      upstreamBody = { product_id: validId.value }
    }
  }

  const result = await executeAuthenticatedMedusa(request, {
    method: 'POST',
    upstreamPath: '/store/customers/me/wishlist',
    body: upstreamBody,
    ...options,
  })

  const responseBody =
    hasProductId &&
    result.status >= 200 &&
    result.status < 300 &&
    result.body &&
    typeof result.body === 'object' &&
    !Array.isArray(result.body)
      ? {
          ...result.body,
          favorites_count: normalizeFavoritesCount(
            (result.body as Record<string, unknown>).favorites_count
          ),
        }
      : result.body

  return jsonBffResponse(responseBody, {
    status: result.status,
    setCookies: result.setCookies,
    extraHeaders: result.retryAfter
      ? { 'Retry-After': result.retryAfter }
      : undefined,
  })
}
