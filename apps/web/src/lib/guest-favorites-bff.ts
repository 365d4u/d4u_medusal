import {
  AccountInputError,
  accountInput,
  guestFavoriteTokenHeader,
  type GuestFavoriteUpdate,
} from '../../../../packages/contracts/src/account.ts'
import {
  BFF_SECURITY_HEADERS,
  MAX_UPSTREAM_AUTH_RESPONSE_BYTES,
  UPSTREAM_FETCH_TIMEOUT_MS,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
  buildForwardedClientHeaders,
  computeRefreshMaxAgeFromAuthoritative,
  executeAuthenticatedMedusa,
  fetchUpstreamJsonWithTimeout,
  isSecureCookieRequest,
  isSessionAuth401,
  jsonBffResponse,
  mergeSetCookieHeaders,
  parseAuthoritativeRefreshExpiresAt,
  parseCookieHeader,
  readAllowedJsonBody,
  readAuthCookies,
  resolveBffUpstreamConfig,
  stripTokenFields,
  validateMutationRequest,
  type BffRuntimeOptions,
} from './bff-auth.ts'
import { normalizeFavoritesCount } from './format.ts'

export const GUEST_FAVORITE_COOKIE_NAME_SECURE = '__Host-guest-favorite'
export const GUEST_FAVORITE_COOKIE_NAME_INSECURE = 'd4u_guest_favorite'

const GUEST_FAVORITE_TOKEN_PATTERN = /^[a-f0-9]{64}$/

const PRIVATE_NO_STORE_HEADERS: Readonly<Record<string, string>> = {
  ...BFF_SECURITY_HEADERS,
  'Cache-Control': 'private, no-store',
}

export interface ParsedGuestFavoriteCookie {
  present: boolean
  token: string | null
}

export function resolveGuestFavoriteCookieName(secure: boolean): string {
  return secure
    ? GUEST_FAVORITE_COOKIE_NAME_SECURE
    : GUEST_FAVORITE_COOKIE_NAME_INSECURE
}

export function isValidGuestFavoriteToken(value: unknown): value is string {
  return typeof value === 'string' && GUEST_FAVORITE_TOKEN_PATTERN.test(value)
}

/**
 * Reads the guest favorite HttpOnly cookie.
 * Over HTTPS/production, strictly reads `__Host-guest-favorite` only (never falling back
 * to a non-prefixed cookie to prevent subdomain cookie tossing).
 */
export function readGuestFavoriteCookie(
  request: Request,
  env: Record<string, string | undefined> = process.env
): ParsedGuestFavoriteCookie {
  const secure = isSecureCookieRequest(request, env)
  const cookies = parseCookieHeader(request.headers.get('cookie'))
  const raw = secure
    ? cookies[GUEST_FAVORITE_COOKIE_NAME_SECURE]
    : (cookies[GUEST_FAVORITE_COOKIE_NAME_INSECURE] ??
        cookies[GUEST_FAVORITE_COOKIE_NAME_SECURE])

  if (raw === undefined) {
    return { present: false, token: null }
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return { present: false, token: null }
  }
  if (!isValidGuestFavoriteToken(trimmed)) {
    return { present: true, token: null }
  }
  return { present: true, token: trimmed }
}

/**
 * Serializes the guest favorite HttpOnly cookie.
 * Under HTTPS/production uses `__Host-guest-favorite` with `Path=/; HttpOnly; SameSite=Lax; Secure`
 * and omits `Domain` as required by the `__Host-` cookie prefix contract.
 */
export function serializeGuestFavoriteCookie(
  token: string,
  options: { maxAge: number; secure: boolean }
): string {
  const name = resolveGuestFavoriteCookieName(options.secure)
  const maxAge = Math.max(0, Math.floor(options.maxAge))
  const parts = [
    `${name}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ]
  if (options.secure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function buildClearGuestFavoriteCookieHeader(options: {
  secure: boolean
}): string {
  return serializeGuestFavoriteCookie('', {
    maxAge: 0,
    secure: options.secure,
  })
}

function buildGuestFavoriteCookieFromExpiresAt(
  token: string,
  expiresAt: unknown,
  options: { secure: boolean; nowMs: number }
): string | null {
  const parsed = parseAuthoritativeRefreshExpiresAt(expiresAt)
  if (!parsed) return null
  const { maxAgeSeconds } = computeRefreshMaxAgeFromAuthoritative(
    parsed.iso,
    options.nowMs
  )
  return serializeGuestFavoriteCookie(token, {
    maxAge: maxAgeSeconds,
    secure: options.secure,
  })
}

function stripGuestSensitiveFields(
  value: Record<string, unknown>
): Record<string, unknown> {
  const cleaned = stripTokenFields(value)
  delete cleaned.token
  return cleaned
}

function jsonPrivateResponse(
  body: unknown,
  options: {
    status?: number
    setCookies?: string[]
    extraHeaders?: Record<string, string>
  } = {}
): Response {
  const safeBody =
    body && typeof body === 'object' && !Array.isArray(body)
      ? stripGuestSensitiveFields(body as Record<string, unknown>)
      : body
  return jsonBffResponse(safeBody, {
    status: options.status,
    setCookies: options.setCookies,
    extraHeaders: {
      ...PRIVATE_NO_STORE_HEADERS,
      ...(options.extraHeaders ?? {}),
    },
  })
}

function extractRetryAfterHeaders(
  retryAfter: string | null | undefined,
  body?: Record<string, unknown>
): Record<string, string> | undefined {
  if (retryAfter && retryAfter.trim()) {
    return { 'Retry-After': retryAfter.trim() }
  }
  const seconds = body?.retry_after_seconds
  if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) {
    return { 'Retry-After': String(Math.ceil(seconds)) }
  }
  return undefined
}

function normalizeProductIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item === 'string') {
      const trimmed = item.trim()
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed)
        out.push(trimmed)
      }
    }
  }
  return out
}

function isInvalidGuestTokenError(
  status: number,
  body: Record<string, unknown>
): boolean {
  return status === 401 && body.code === 'INVALID_GUEST_TOKEN'
}

function parseGuestFavoriteUpdateInput(
  rawBody: Record<string, unknown>
): { ok: true; input: GuestFavoriteUpdate } | { ok: false; response: Response } {
  try {
    const input = accountInput.guestFavorite(rawBody)
    return { ok: true, input }
  } catch (err) {
    if (err instanceof AccountInputError) {
      return {
        ok: false,
        response: jsonPrivateResponse(
          { code: 'INVALID_INPUT', message: err.message },
          { status: 400 }
        ),
      }
    }
    return {
      ok: false,
      response: jsonPrivateResponse(
        { code: 'INVALID_INPUT', message: 'Invalid favorite update request.' },
        { status: 400 }
      ),
    }
  }
}

function resolveMemberActionFromGuestUpdate(
  input: GuestFavoriteUpdate
): 'save' | 'remove' {
  if (input.action === 'toggle') {
    return input.expected_saved ? 'remove' : 'save'
  }
  return input.action
}

function wantsGuestSave(input: GuestFavoriteUpdate): boolean {
  return input.action === 'save' || (input.action === 'toggle' && !input.expected_saved)
}

function mapUpstreamFetchError(
  err: unknown,
  setCookies: string[] = []
): Response {
  if (err instanceof UpstreamTimeoutError) {
    return jsonPrivateResponse(
      {
        code: 'UPSTREAM_TIMEOUT',
        message: 'Favorites service timed out. Please try again.',
      },
      { status: 504, setCookies }
    )
  }
  if (err instanceof UpstreamResponseTooLargeError) {
    return jsonPrivateResponse(
      {
        code: 'INVALID_UPSTREAM_RESPONSE',
        message: 'Favorites service returned an invalid response.',
      },
      { status: 502, setCookies }
    )
  }
  return jsonPrivateResponse(
    {
      code: 'FAVORITES_UNAVAILABLE',
      message: 'Favorites service is temporarily unavailable.',
    },
    { status: 503, setCookies }
  )
}

interface GuestListFetchResult {
  status: number
  productIds: string[]
  body: Record<string, unknown>
  setCookies: string[]
  retryAfter: string | null
  clearedInvalidToken: boolean
  hasSession: boolean
}

async function fetchGuestFavoritesUpstream(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<GuestListFetchResult> {
  const secure = isSecureCookieRequest(request, options.env)
  const nowFn = options.nowMs ?? Date.now
  const cookieState = readGuestFavoriteCookie(request, options.env)

  // Never issue a session on passive GET reads when no guest cookie exists.
  if (!cookieState.present) {
    return {
      status: 200,
      productIds: [],
      body: { product_ids: [] },
      setCookies: [],
      retryAfter: null,
      clearedInvalidToken: false,
      hasSession: false,
    }
  }

  // Malformed cookie value: fail closed & clear without forwarding garbage upstream.
  if (!cookieState.token) {
    return {
      status: 401,
      productIds: [],
      body: { code: 'INVALID_GUEST_TOKEN', message: 'Guest favorites session is invalid.' },
      setCookies: [buildClearGuestFavoriteCookieHeader({ secure })],
      retryAfter: null,
      clearedInvalidToken: true,
      hasSession: false,
    }
  }

  const configResult = resolveBffUpstreamConfig(options.env)
  if (!configResult.ok) {
    return {
      status: 503,
      productIds: [],
      body: {
        code: 'BFF_CONFIG_UNAVAILABLE',
        message: 'Store API publishable key is not configured.',
      },
      setCookies: [],
      retryAfter: null,
      clearedInvalidToken: false,
      hasSession: true,
    }
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const { backendUrl, publishableKey } = configResult.config

  try {
    // Construct upstream headers from scratch; NEVER forward browser Origin or Cookie.
    const headers = buildForwardedClientHeaders(
      request,
      {
        'x-publishable-api-key': publishableKey,
        [guestFavoriteTokenHeader]: cookieState.token,
      },
      options.env
    )

    const upstreamRes = await fetchUpstreamJsonWithTimeout(
      fetchImpl,
      `${backendUrl}/store/guest-favorites`,
      {
        method: 'GET',
        headers,
        cache: 'no-store',
      },
      {
        timeoutMs: options.timeoutMs ?? UPSTREAM_FETCH_TIMEOUT_MS,
        maxResponseBytes:
          options.maxResponseBytes ?? MAX_UPSTREAM_AUTH_RESPONSE_BYTES,
      }
    )

    const retryAfter = upstreamRes.headers.get('retry-after')
    const parsed = stripGuestSensitiveFields(upstreamRes.body)

    if (upstreamRes.status === 200) {
      const productIds = normalizeProductIdList(parsed.product_ids)
      const renewedCookie = buildGuestFavoriteCookieFromExpiresAt(
        cookieState.token,
        parsed.expires_at,
        { secure, nowMs: nowFn() }
      )
      return {
        status: 200,
        productIds,
        body: { product_ids: productIds },
        setCookies: renewedCookie ? [renewedCookie] : [],
        retryAfter: null,
        clearedInvalidToken: false,
        hasSession: true,
      }
    }

    if (isInvalidGuestTokenError(upstreamRes.status, parsed)) {
      return {
        status: 401,
        productIds: [],
        body: {
          code: 'INVALID_GUEST_TOKEN',
          message:
            typeof parsed.message === 'string' && parsed.message.trim()
              ? parsed.message.trim()
              : 'Guest favorites session expired.',
        },
        setCookies: [buildClearGuestFavoriteCookieHeader({ secure })],
        retryAfter,
        clearedInvalidToken: true,
        hasSession: false,
      }
    }

    // 429 RATE_LIMITED and 5xx MUST preserve the existing guest cookie untouched.
    return {
      status: upstreamRes.status,
      productIds: [],
      body: parsed,
      setCookies: [],
      retryAfter,
      clearedInvalidToken: false,
      hasSession: true,
    }
  } catch (err) {
    if (err instanceof UpstreamTimeoutError) {
      return {
        status: 504,
        productIds: [],
        body: {
          code: 'UPSTREAM_TIMEOUT',
          message: 'Favorites service timed out. Please try again.',
        },
        setCookies: [],
        retryAfter: null,
        clearedInvalidToken: false,
        hasSession: true,
      }
    }
    if (err instanceof UpstreamResponseTooLargeError) {
      return {
        status: 502,
        productIds: [],
        body: {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: 'Favorites service returned an invalid response.',
        },
        setCookies: [],
        retryAfter: null,
        clearedInvalidToken: false,
        hasSession: true,
      }
    }
    return {
      status: 503,
      productIds: [],
      body: {
        code: 'FAVORITES_UNAVAILABLE',
        message: 'Favorites service is temporarily unavailable.',
      },
      setCookies: [],
      retryAfter: null,
      clearedInvalidToken: false,
      hasSession: true,
    }
  }
}

async function executeGuestFavoritePostCore(
  request: Request,
  input: GuestFavoriteUpdate,
  options: BffRuntimeOptions & { includeMode?: boolean } = {}
): Promise<Response> {
  const secure = isSecureCookieRequest(request, options.env)
  const nowFn = options.nowMs ?? Date.now
  const fetchImpl = options.fetchImpl ?? fetch
  const cookieState = readGuestFavoriteCookie(request, options.env)

  // Present but malformed cookie -> clear and fail with 401 INVALID_GUEST_TOKEN (no silent re-issue).
  if (cookieState.present && !cookieState.token) {
    return jsonPrivateResponse(
      {
        code: 'INVALID_GUEST_TOKEN',
        message: 'Guest favorites session is invalid.',
      },
      {
        status: 401,
        setCookies: [buildClearGuestFavoriteCookieHeader({ secure })],
      }
    )
  }

  // Never issue a brand-new guest session just to perform a `remove` when no cookie exists.
  if (!cookieState.present && !wantsGuestSave(input)) {
    return jsonPrivateResponse(
      {
        code: 'INVALID_GUEST_TOKEN',
        message: 'No active guest favorites session.',
      },
      { status: 401 }
    )
  }

  const configResult = resolveBffUpstreamConfig(options.env)
  if (!configResult.ok) {
    return jsonPrivateResponse(
      {
        code: 'BFF_CONFIG_UNAVAILABLE',
        message: 'Store API publishable key is not configured.',
      },
      { status: 503 }
    )
  }

  const { backendUrl, publishableKey } = configResult.config
  let activeToken = cookieState.token
  let issuedSetCookie: string | null = null

  // On-demand issuance strictly on first explicit save when no guest cookie exists.
  if (!activeToken) {
    try {
      const issueHeaders = buildForwardedClientHeaders(
        request,
        {
          'Content-Type': 'application/json',
          'x-publishable-api-key': publishableKey,
        },
        options.env
      )
      const issueRes = await fetchUpstreamJsonWithTimeout(
        fetchImpl,
        `${backendUrl}/store/guest-favorites/session`,
        {
          method: 'POST',
          headers: issueHeaders,
          body: JSON.stringify({}),
          cache: 'no-store',
        },
        {
          timeoutMs: options.timeoutMs ?? UPSTREAM_FETCH_TIMEOUT_MS,
          maxResponseBytes:
            options.maxResponseBytes ?? MAX_UPSTREAM_AUTH_RESPONSE_BYTES,
        }
      )

      const retryAfter = issueRes.headers.get('retry-after')
      if (issueRes.status !== 201 && issueRes.status !== 200) {
        return jsonPrivateResponse(stripGuestSensitiveFields(issueRes.body), {
          status: issueRes.status,
          extraHeaders: extractRetryAfterHeaders(retryAfter, issueRes.body),
        })
      }

      const mintedToken =
        typeof issueRes.body.token === 'string' ? issueRes.body.token.trim() : ''
      if (!isValidGuestFavoriteToken(mintedToken)) {
        return jsonPrivateResponse(
          {
            code: 'INVALID_UPSTREAM_RESPONSE',
            message: 'Guest session response is incomplete.',
          },
          { status: 502 }
        )
      }

      const setCookie = buildGuestFavoriteCookieFromExpiresAt(
        mintedToken,
        issueRes.body.expires_at,
        { secure, nowMs: nowFn() }
      )
      if (!setCookie) {
        return jsonPrivateResponse(
          {
            code: 'INVALID_UPSTREAM_RESPONSE',
            message: 'Guest session response is missing a valid expires_at.',
          },
          { status: 502 }
        )
      }

      activeToken = mintedToken
      issuedSetCookie = setCookie
    } catch (err) {
      return mapUpstreamFetchError(err)
    }
  }

  // Forward the guest favorite mutation without ever forwarding browser Origin.
  try {
    const updateHeaders = buildForwardedClientHeaders(
      request,
      {
        'Content-Type': 'application/json',
        'x-publishable-api-key': publishableKey,
        [guestFavoriteTokenHeader]: activeToken,
      },
      options.env
    )

    const updateRes = await fetchUpstreamJsonWithTimeout(
      fetchImpl,
      `${backendUrl}/store/guest-favorites`,
      {
        method: 'POST',
        headers: updateHeaders,
        body: JSON.stringify(input),
        cache: 'no-store',
      },
      {
        timeoutMs: options.timeoutMs ?? UPSTREAM_FETCH_TIMEOUT_MS,
        maxResponseBytes:
          options.maxResponseBytes ?? MAX_UPSTREAM_AUTH_RESPONSE_BYTES,
      }
    )

    const retryAfter = updateRes.headers.get('retry-after')
    const parsed = stripGuestSensitiveFields(updateRes.body)

    if (updateRes.status === 200) {
      const renewedCookie =
        buildGuestFavoriteCookieFromExpiresAt(activeToken, parsed.expires_at, {
          secure,
          nowMs: nowFn(),
        }) ?? issuedSetCookie
      const saved = Boolean(parsed.saved)
      const favoritesCount = normalizeFavoritesCount(parsed.favorites_count)
      return jsonPrivateResponse(
        {
          ...(options.includeMode ? { mode: 'guest' as const } : {}),
          saved,
          favorites_count: favoritesCount,
          session_established: true,
        },
        {
          status: 200,
          setCookies: renewedCookie ? [renewedCookie] : [],
        }
      )
    }

    if (isInvalidGuestTokenError(updateRes.status, parsed)) {
      // Clear expired/invalid cookie; never silently re-issue in the same request.
      return jsonPrivateResponse(
        {
          code: 'INVALID_GUEST_TOKEN',
          message:
            typeof parsed.message === 'string' && parsed.message.trim()
              ? parsed.message.trim()
              : 'Guest favorites session expired.',
        },
        {
          status: 401,
          setCookies: [buildClearGuestFavoriteCookieHeader({ secure })],
          extraHeaders: extractRetryAfterHeaders(retryAfter, parsed),
        }
      )
    }

    // 404 / 409 / 429 / 503: strictly preserve the guest cookie (including a freshly
    // issued cookie if session issuance succeeded before a 404/409/429/503 update).
    return jsonPrivateResponse(
      {
        ...parsed,
        ...(issuedSetCookie ? { session_established: true } : {}),
      },
      {
        status: updateRes.status,
        setCookies: issuedSetCookie ? [issuedSetCookie] : [],
        extraHeaders: extractRetryAfterHeaders(retryAfter, parsed),
      }
    )
  } catch (err) {
    return mapUpstreamFetchError(err, issuedSetCookie ? [issuedSetCookie] : [])
  }
}

/**
 * `GET /account/api/guest-favorites`:
 * Returns `{ product_ids }` for the active guest cookie.
 * When no guest cookie is present, returns `{ product_ids: [] }` immediately
 * without calling Store or issuing a guest token.
 */
export async function handleGuestFavoritesGet(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const result = await fetchGuestFavoritesUpstream(request, options)
  return jsonPrivateResponse(result.body, {
    status: result.status,
    setCookies: result.setCookies,
    extraHeaders: extractRetryAfterHeaders(result.retryAfter, result.body),
  })
}

/**
 * `POST /account/api/guest-favorites`:
 * Strict same-origin CSRF + `accountInput.guestFavorite` validation.
 * Issues a guest token on-demand on first save, renews HttpOnly cookie from `expires_at`,
 * preserves cookie on 429/404/409/503, and clears cookie only on 401 `INVALID_GUEST_TOKEN`.
 */
export async function handleGuestFavoritesPost(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const csrfRejection = validateMutationRequest(request, {
    requireJson: true,
    env: options.env,
  })
  if (csrfRejection) {
    return jsonPrivateResponse(await csrfRejection.json().catch(() => ({})), {
      status: csrfRejection.status,
    })
  }

  const bodyResult = await readAllowedJsonBody(request, [
    'product_id',
    'action',
    'expected_saved',
  ])
  if (!bodyResult.ok) {
    return jsonPrivateResponse(
      await bodyResult.response.json().catch(() => ({})),
      { status: bodyResult.response.status }
    )
  }

  const validated = parseGuestFavoriteUpdateInput(bodyResult.body)
  if (!validated.ok) return validated.response

  return executeGuestFavoritePostCore(request, validated.input, options)
}

/**
 * `POST /account/api/wishlist/merge-guest`:
 * Merges the browser's HttpOnly guest favorite cookie into the authenticated member's
 * wishlist atomically via `POST /store/customers/me/wishlist/merge-guest`.
 * - Rejects cross-origin requests and any non-empty JSON body.
 * - No-ops immediately with `{ merged: false, merged_count: 0, product_ids: null, counts: [] }`
 *   when no guest cookie is present.
 * - Clears guest cookie ONLY on 200 or `401 INVALID_GUEST_TOKEN`; preserves guest cookie on
 *   429, 503, network/timeout errors, or member session 401.
 */
export async function handleWishlistMergeGuestPost(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const csrfRejection = validateMutationRequest(request, {
    requireJson: true,
    env: options.env,
  })
  if (csrfRejection) {
    return jsonPrivateResponse(await csrfRejection.json().catch(() => ({})), {
      status: csrfRejection.status,
    })
  }

  const bodyResult = await readAllowedJsonBody(request, [])
  if (!bodyResult.ok) {
    return jsonPrivateResponse(
      await bodyResult.response.json().catch(() => ({})),
      { status: bodyResult.response.status }
    )
  }

  const secure = isSecureCookieRequest(request, options.env)
  const cookieState = readGuestFavoriteCookie(request, options.env)

  if (!cookieState.present) {
    return jsonPrivateResponse(
      {
        merged: false,
        merged_count: 0,
        product_ids: null,
        counts: [],
      },
      { status: 200 }
    )
  }

  const authCookies = readAuthCookies(request)
  if (!authCookies.accessToken && !authCookies.refreshToken) {
    // Preserve guest cookie when member authentication is missing.
    return jsonPrivateResponse(
      {
        code: 'AUTH_REQUIRED',
        message: 'Please sign in to merge saved items.',
      },
      { status: 401 }
    )
  }

  if (!cookieState.token) {
    return jsonPrivateResponse(
      {
        code: 'INVALID_GUEST_TOKEN',
        message: 'Guest favorites session is invalid.',
      },
      {
        status: 401,
        setCookies: [buildClearGuestFavoriteCookieHeader({ secure })],
      }
    )
  }

  const result = await executeAuthenticatedMedusa(request, {
    method: 'POST',
    upstreamPath: '/store/customers/me/wishlist/merge-guest',
    body: {},
    extraUpstreamHeaders: {
      [guestFavoriteTokenHeader]: cookieState.token,
    },
    maxResponseBytes:
      options.maxResponseBytes ?? MAX_UPSTREAM_AUTH_RESPONSE_BYTES,
    ...options,
  })

  if (result.status === 200) {
    const productIds = normalizeProductIdList(result.body.product_ids)
    const rawCounts = Array.isArray(result.body.counts) ? result.body.counts : []
    const counts = rawCounts
      .filter(
        (entry): entry is Record<string, unknown> =>
          Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry)
      )
      .map((entry) => ({
        product_id: typeof entry.product_id === 'string' ? entry.product_id.trim() : '',
        favorites_count: normalizeFavoritesCount(entry.favorites_count),
      }))
      .filter((entry) => entry.product_id.length > 0)
    const mergedCount = normalizeFavoritesCount(result.body.merged_count)

    return jsonPrivateResponse(
      {
        merged: true,
        merged_count: mergedCount,
        product_ids: productIds,
        counts,
      },
      {
        status: 200,
        setCookies: mergeSetCookieHeaders(result.setCookies, [
          buildClearGuestFavoriteCookieHeader({ secure }),
        ]),
      }
    )
  }

  if (isInvalidGuestTokenError(result.status, result.body)) {
    // Confirmed consumed/expired guest token: clear guest cookie while keeping member cookies intact.
    return jsonPrivateResponse(
      {
        code: 'INVALID_GUEST_TOKEN',
        message:
          typeof result.body.message === 'string' && result.body.message.trim()
            ? result.body.message.trim()
            : 'Guest favorites session was already merged or expired.',
      },
      {
        status: 401,
        setCookies: mergeSetCookieHeaders(result.setCookies, [
          buildClearGuestFavoriteCookieHeader({ secure }),
        ]),
        extraHeaders: extractRetryAfterHeaders(result.retryAfter, result.body),
      }
    )
  }

  // 429, 503, 502, 504, or member AUTH_REQUIRED / SESSION_REVOKED -> preserve guest cookie.
  return jsonPrivateResponse(result.body, {
    status: result.status,
    setCookies: result.setCookies,
    extraHeaders: extractRetryAfterHeaders(result.retryAfter, result.body),
  })
}

async function fetchFreshFavoritesCounts(
  request: Request,
  productIds: readonly string[],
  options: BffRuntimeOptions = {}
): Promise<Record<string, number>> {
  if (productIds.length === 0) return {}
  const configResult = resolveBffUpstreamConfig(options.env)
  if (!configResult.ok) return {}

  const fetchImpl = options.fetchImpl ?? fetch
  const { backendUrl, publishableKey } = configResult.config
  const counts: Record<string, number> = {}
  const chunkSize = 50
  const maxIds = productIds.slice(0, 200)
  const effectiveTimeout = Math.min(
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : UPSTREAM_FETCH_TIMEOUT_MS,
    3_000
  )

  for (let i = 0; i < maxIds.length; i += chunkSize) {
    const chunk = maxIds.slice(i, i + chunkSize)
    try {
      const qs = new URLSearchParams({
        ids: chunk.join(','),
        limit: String(chunk.length),
      })
      const headers = buildForwardedClientHeaders(
        request,
        { 'x-publishable-api-key': publishableKey },
        options.env
      )
      const res = await fetchUpstreamJsonWithTimeout(
        fetchImpl,
        `${backendUrl}/store/catalog/products?${qs.toString()}`,
        {
          method: 'GET',
          headers,
          cache: 'no-store',
        },
        {
          timeoutMs: effectiveTimeout,
          maxResponseBytes: MAX_UPSTREAM_AUTH_RESPONSE_BYTES * 2,
        }
      )
      if (res.status !== 200 || !Array.isArray(res.body.products)) {
        continue
      }
      for (const raw of res.body.products) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
        const rec = raw as Record<string, unknown>
        const id = typeof rec.id === 'string' ? rec.id.trim() : ''
        if (id && rec.favorites_count !== undefined) {
          counts[id] = normalizeFavoritesCount(rec.favorites_count)
        }
      }
    } catch {
      // Soft-fail fresh count lookup so passive favorites hydration never fails.
    }
  }

  return counts
}

/**
 * `GET /account/api/favorites`:
 * Unified storefront read endpoint for PDP, StickyBar, and catalog cards:
 * - Member cookies present -> lightweight read of `GET /store/customers/me/wishlist` (no product hydration),
 *   returning `{ mode: 'member', product_ids, has_guest_cookie }`. If the member session was revoked,
 *   clears dead member cookies and falls back seamlessly to guest favorites without emitting a 401 console error.
 * - No member cookies & no guest cookie -> returns `200 { mode: 'guest', product_ids: [], has_guest_session: false }`
 *   with ZERO upstream calls and ZERO token issuance.
 * - No member cookies & guest cookie present -> reads `GET /store/guest-favorites`, rolling cookie expiry;
 *   converts `401 INVALID_GUEST_TOKEN` into `200 { mode: 'guest', product_ids: [], has_guest_session: false, cleared_invalid_token: true }`
 *   while clearing the dead cookie so passive page loads produce zero console 401 errors.
 */
export async function handleStorefrontFavoritesGet(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const authCookies = readAuthCookies(request)
  const guestCookie = readGuestFavoriteCookie(request, options.env)
  let inheritedSetCookies: string[] = []
  let sessionRevoked = false

  if (authCookies.accessToken || authCookies.refreshToken) {
    const memberRes = await executeAuthenticatedMedusa(request, {
      method: 'GET',
      upstreamPath: '/store/customers/me/wishlist',
      ...options,
    })

    if (memberRes.status === 200) {
      const productIds = normalizeProductIdList(memberRes.body.ids)
      const counts = await fetchFreshFavoritesCounts(request, productIds, options)
      return jsonPrivateResponse(
        {
          mode: 'member',
          product_ids: productIds,
          ...(Object.keys(counts).length > 0 ? { counts } : {}),
          has_guest_cookie: guestCookie.present,
        },
        {
          status: 200,
          setCookies: memberRes.setCookies,
        }
      )
    }

    if (isSessionAuth401(memberRes.status, memberRes.body)) {
      inheritedSetCookies = memberRes.setCookies
      sessionRevoked = true
    } else if (memberRes.status === 429) {
      return jsonPrivateResponse(memberRes.body, {
        status: 429,
        setCookies: memberRes.setCookies,
        extraHeaders: extractRetryAfterHeaders(memberRes.retryAfter, memberRes.body),
      })
    } else {
      // Non-auth upstream failure during passive hydration: degrade softly without red console errors.
      return jsonPrivateResponse(
        {
          mode: 'member',
          product_ids: [],
          has_guest_cookie: guestCookie.present,
          degraded: true,
        },
        {
          status: 200,
          setCookies: memberRes.setCookies,
        }
      )
    }
  }

  const guestRes = await fetchGuestFavoritesUpstream(request, options)
  const mergedCookies = mergeSetCookieHeaders(inheritedSetCookies, guestRes.setCookies)

  if (guestRes.status === 200) {
    const counts = await fetchFreshFavoritesCounts(
      request,
      guestRes.productIds,
      options
    )
    return jsonPrivateResponse(
      {
        mode: 'guest',
        product_ids: guestRes.productIds,
        ...(Object.keys(counts).length > 0 ? { counts } : {}),
        has_guest_session: guestRes.hasSession,
        ...(sessionRevoked ? { session_revoked: true } : {}),
      },
      {
        status: 200,
        setCookies: mergedCookies,
      }
    )
  }

  if (guestRes.clearedInvalidToken) {
    return jsonPrivateResponse(
      {
        mode: 'guest',
        product_ids: [],
        has_guest_session: false,
        cleared_invalid_token: true,
        ...(sessionRevoked ? { session_revoked: true } : {}),
      },
      {
        status: 200,
        setCookies: mergedCookies,
      }
    )
  }

  return jsonPrivateResponse(guestRes.body, {
    status: guestRes.status,
    setCookies: mergedCookies,
    extraHeaders: extractRetryAfterHeaders(guestRes.retryAfter, guestRes.body),
  })
}

/**
 * `POST /account/api/favorites`:
 * Unified storefront write endpoint:
 * - Strict same-origin CSRF + `accountInput.guestFavorite` validation.
 * - Authenticated member cookies present -> routes to `POST /store/customers/me/wishlist`
 *   (preserving member session-revocation 401 semantics and authoritative count).
 * - Unauthenticated guest -> routes to guest favorites with on-demand session issuance,
 *   HttpOnly cookie rolling renewal, 429 cookie preservation, and 401 invalid-token cleanup.
 */
export async function handleStorefrontFavoritesPost(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const csrfRejection = validateMutationRequest(request, {
    requireJson: true,
    env: options.env,
  })
  if (csrfRejection) {
    return jsonPrivateResponse(await csrfRejection.json().catch(() => ({})), {
      status: csrfRejection.status,
    })
  }

  const bodyResult = await readAllowedJsonBody(request, [
    'product_id',
    'action',
    'expected_saved',
  ])
  if (!bodyResult.ok) {
    return jsonPrivateResponse(
      await bodyResult.response.json().catch(() => ({})),
      { status: bodyResult.response.status }
    )
  }

  const validated = parseGuestFavoriteUpdateInput(bodyResult.body)
  if (!validated.ok) return validated.response

  const authCookies = readAuthCookies(request)
  if (authCookies.accessToken || authCookies.refreshToken) {
    const memberAction = resolveMemberActionFromGuestUpdate(validated.input)
    const guestCookie = readGuestFavoriteCookie(request, options.env)

    const result = await executeAuthenticatedMedusa(request, {
      method: 'POST',
      upstreamPath: '/store/customers/me/wishlist',
      body: {
        product_id: validated.input.product_id,
        action: memberAction,
      },
      ...options,
    })

    if (result.status >= 200 && result.status < 300) {
      const ids = normalizeProductIdList(result.body.ids)
      const saved =
        typeof result.body.saved === 'boolean'
          ? result.body.saved
          : ids.includes(validated.input.product_id)
      const favoritesCount = normalizeFavoritesCount(result.body.favorites_count)
      return jsonPrivateResponse(
        {
          mode: 'member',
          ids,
          saved,
          favorites_count: favoritesCount,
          has_guest_cookie: guestCookie.present,
        },
        {
          status: 200,
          setCookies: result.setCookies,
        }
      )
    }

    return jsonPrivateResponse(result.body, {
      status: result.status,
      setCookies: result.setCookies,
      extraHeaders: extractRetryAfterHeaders(result.retryAfter, result.body),
    })
  }

  return executeGuestFavoritePostCore(request, validated.input, {
    ...options,
    includeMode: true,
  })
}
