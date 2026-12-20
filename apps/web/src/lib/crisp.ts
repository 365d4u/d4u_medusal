export const CRISP_SCRIPT_URL = 'https://client.crisp.chat/l.js'
export const CRISP_SCRIPT_ID = 'd4u-crisp-script'
export const CRISP_SCRIPT_ATTR = 'data-d4u-crisp'
export const CRISP_AUTH_MARKER_STORAGE_KEY = 'd4u_crisp_authed_v1'

/**
 * Strict 36-character UUID format for Crisp Website IDs.
 * Leading and trailing ASCII whitespace is trimmed before validation;
 * empty strings, placeholders, and non-UUID values fail closed (disabled).
 */
export const CRISP_WEBSITE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Minimal official Crisp CSP origins for reference when configuring edge CSP.
 * Zero origins are required when NEXT_PUBLIC_CRISP_WEBSITE_ID is left blank.
 */
export const CRISP_CSP_ALLOWLIST = {
  scriptSrc: ['https://client.crisp.chat'],
  connectSrc: [
    'https://client.crisp.chat',
    'wss://client.relay.crisp.chat',
    'wss://stream.relay.crisp.chat',
  ],
  imgSrc: ['https://image.crisp.chat', 'https://storage.crisp.chat'],
  styleSrc: ['https://client.crisp.chat'],
  fontSrc: ['https://client.crisp.chat'],
} as const

/**
 * Payment gateway callback / return redirect routes where Crisp MUST NEVER
 * load or delay redirects. All other storefront routes (public pages,
 * `/checkout`, `/account/*`, `/pay/[token]`) are permitted.
 */
export const CRISP_EXCLUDED_PATH_PREFIXES = [
  '/pay/callback',
  '/pay/return',
  '/payit',
  '/checkout/callback',
  '/checkout/return',
] as const

/**
 * Routes where anonymous payment isolation forbids automatic `/account/api/auth/session`
 * probes even when Crisp is enabled.
 */
const CRISP_NO_SESSION_PROBE_PREFIXES = ['/pay', '/payit'] as const

const CRISP_RUNTIME_SYMBOL = Symbol.for('d4u.web.crisp.runtime.v1')
const MAX_CRISP_EMAIL_LENGTH = 254
const MAX_CRISP_NICKNAME_LENGTH = 80

export type CrispCommandTuple =
  | ['safe', boolean]
  | ['do', 'chat:hide' | 'chat:show' | 'chat:open' | 'chat:close']
  | ['do', 'session:reset', [boolean]]
  | ['set', 'user:email', [string]]
  | ['set', 'user:nickname', [string]]
  | ['on', 'session:loaded' | 'chat:opened' | 'chat:closed' | 'message:received', () => void]

export interface CrispQueueLike {
  push: (...items: CrispCommandTuple[]) => unknown
}

export interface CrispBrowserWindow {
  $crisp?: CrispQueueLike
  CRISP_WEBSITE_ID?: string
  location?: {
    pathname?: string
  }
  localStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  [CRISP_RUNTIME_SYMBOL]?: CrispRuntimeState
}

export interface CrispScriptElementLike {
  id: string
  src: string
  async: boolean
  referrerPolicy: string
  setAttribute(name: string, value: string): void
}

export interface CrispDocumentLike {
  head?: { appendChild(node: unknown): unknown } | null
  documentElement?: { appendChild(node: unknown): unknown } | null
  getElementById(id: string): unknown
  querySelector(selector: string): unknown
  createElement(tag: string): CrispScriptElementLike
}

export interface CrispRuntimeOverrides {
  env?: Record<string, string | undefined>
  getWindow?: () => CrispBrowserWindow | null
  getDocument?: () => CrispDocumentLike | null
}

export interface CrispCustomerIdentityInput {
  email?: string | null
  first_name?: string | null
  last_name?: string | null
}

export interface CrispUiSnapshot {
  unreadCount: number
  chatOpen: boolean
}

export interface CrispRuntimeState {
  websiteId: string | null
  bootstrapped: boolean
  scriptRequested: boolean
  listenersBound: boolean
  sessionLoaded: boolean
  chatOpen: boolean
  pendingOpen: boolean
  unreadCount: number
  syncedEmail: string | null
  syncedNickname: string | null
  snapshot: CrispUiSnapshot
}

const DEFAULT_SERVER_UI_SNAPSHOT: CrispUiSnapshot = Object.freeze({
  unreadCount: 0,
  chatOpen: false,
})

const uiListeners = new Set<() => void>()

function createFreshRuntimeState(): CrispRuntimeState {
  return {
    websiteId: null,
    bootstrapped: false,
    scriptRequested: false,
    listenersBound: false,
    sessionLoaded: false,
    chatOpen: false,
    pendingOpen: false,
    unreadCount: 0,
    syncedEmail: null,
    syncedNickname: null,
    snapshot: DEFAULT_SERVER_UI_SNAPSHOT,
  }
}

function getDefaultWindow(): CrispBrowserWindow | null {
  if (typeof window === 'undefined') return null
  return window as unknown as CrispBrowserWindow
}

function getDefaultDocument(): CrispDocumentLike | null {
  if (typeof document === 'undefined') return null
  return document as unknown as CrispDocumentLike
}

function resolveWindow(overrides?: CrispRuntimeOverrides): CrispBrowserWindow | null {
  return overrides?.getWindow ? overrides.getWindow() : getDefaultWindow()
}

function resolveDocument(overrides?: CrispRuntimeOverrides): CrispDocumentLike | null {
  return overrides?.getDocument ? overrides.getDocument() : getDefaultDocument()
}

function getOrCreateRuntimeState(win: CrispBrowserWindow): CrispRuntimeState {
  let state = win[CRISP_RUNTIME_SYMBOL]
  if (!state) {
    state = createFreshRuntimeState()
    win[CRISP_RUNTIME_SYMBOL] = state
  }
  return state
}

function emitUiStateChange(state: CrispRuntimeState): void {
  if (
    state.snapshot.unreadCount === state.unreadCount &&
    state.snapshot.chatOpen === state.chatOpen
  ) {
    return
  }
  state.snapshot = Object.freeze({
    unreadCount: state.unreadCount,
    chatOpen: state.chatOpen,
  })
  for (const listener of Array.from(uiListeners)) {
    try {
      listener()
    } catch {
      // Isolate React subscriber errors from Crisp callbacks.
    }
  }
}

function ensureCrispQueue(win: CrispBrowserWindow): CrispQueueLike {
  if (!win.$crisp || typeof win.$crisp.push !== 'function') {
    const queue: CrispCommandTuple[] = []
    win.$crisp = queue
  }
  return win.$crisp
}

function pushCrispCommand(
  win: CrispBrowserWindow,
  command: CrispCommandTuple
): void {
  try {
    ensureCrispQueue(win).push(command)
  } catch {
    // Never allow third-party chat queue errors to disrupt storefront UX.
  }
}

function readAuthMarker(win: CrispBrowserWindow): boolean {
  try {
    return win.localStorage?.getItem(CRISP_AUTH_MARKER_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function writeAuthMarker(win: CrispBrowserWindow, authenticated: boolean): void {
  try {
    if (authenticated) {
      win.localStorage?.setItem(CRISP_AUTH_MARKER_STORAGE_KEY, '1')
    } else {
      win.localStorage?.removeItem(CRISP_AUTH_MARKER_STORAGE_KEY)
    }
  } catch {
    // Ignore restricted storage environments (private browsing / sandboxed iframes).
  }
}

/**
 * Static `process.env.NEXT_PUBLIC_CRISP_WEBSITE_ID` property access so Next.js 15
 * reliably inlines the public value into client bundles at build time.
 */
export function readPublicCrispWebsiteId(
  env?: Record<string, string | undefined>
): string | undefined {
  if (env) {
    return env.NEXT_PUBLIC_CRISP_WEBSITE_ID
  }
  return typeof process !== 'undefined'
    ? process.env.NEXT_PUBLIC_CRISP_WEBSITE_ID
    : undefined
}

export function parseCrispWebsiteId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || !CRISP_WEBSITE_ID_PATTERN.test(trimmed)) {
    return null
  }
  return trimmed.toLowerCase()
}

export function isValidCrispWebsiteId(raw: unknown): raw is string {
  return parseCrispWebsiteId(raw) !== null
}

export function resolveCrispWebsiteId(
  env?: Record<string, string | undefined>
): string | null {
  return parseCrispWebsiteId(readPublicCrispWebsiteId(env))
}

export function isCrispConfigured(
  env?: Record<string, string | undefined>
): boolean {
  return resolveCrispWebsiteId(env) !== null
}

export function normalizeCrispPathname(
  pathname: string | null | undefined
): string {
  if (typeof pathname !== 'string') return ''
  const trimmed = pathname.trim().toLowerCase()
  if (!trimmed) return ''
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? ''
  if (!withoutQuery) return ''
  const withLeadingSlash = withoutQuery.startsWith('/')
    ? withoutQuery
    : `/${withoutQuery}`
  if (withLeadingSlash === '/') return '/'
  return withLeadingSlash.replace(/\/+$/, '') || '/'
}

function matchesRoutePrefix(normalizedPath: string, prefix: string): boolean {
  return normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`)
}

/**
 * Returns `true` on payment gateway callback / return redirect routes where
 * Crisp must be skipped and hidden so it never interferes with redirects.
 */
export function isCrispExcludedRoute(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizeCrispPathname(pathname)
  if (!normalized) return false
  return CRISP_EXCLUDED_PATH_PREFIXES.some((prefix) =>
    matchesRoutePrefix(normalized, prefix)
  )
}

/**
 * Returns `true` when Crisp Live Chat is configured with a valid UUID website ID
 * AND the current route is permitted (public storefront, `/checkout`, `/account/*`,
 * `/pay/[token]`, excluding payment callback/return redirect routes).
 */
export function isCrispEnabledForPath(
  pathname: string | null | undefined,
  env?: Record<string, string | undefined>
): boolean {
  if (!isCrispConfigured(env)) return false
  return !isCrispExcludedRoute(pathname)
}

/**
 * Returns `true` when Crisp may probe `/account/api/auth/session` to sync
 * a signed-in customer's email/nickname. Always returns `false` on `/pay*`
 * and `/payit*` (preserving anonymous payment-link isolation) and excluded routes.
 */
export function shouldProbeCustomerSessionForCrisp(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizeCrispPathname(pathname)
  if (!normalized) return false
  if (isCrispExcludedRoute(normalized)) return false
  return !CRISP_NO_SESSION_PROBE_PREFIXES.some((prefix) =>
    matchesRoutePrefix(normalized, prefix)
  )
}

export function formatCrispCustomerEmail(
  rawEmail: string | null | undefined
): string | null {
  if (typeof rawEmail !== 'string') return null
  const trimmed = rawEmail.trim().toLowerCase()
  if (
    !trimmed ||
    trimmed.length > MAX_CRISP_EMAIL_LENGTH ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)
  ) {
    return null
  }
  return trimmed
}

export function formatCrispCustomerNickname(
  customer: Pick<CrispCustomerIdentityInput, 'first_name' | 'last_name'> | null | undefined
): string | null {
  if (!customer) return null
  const parts = [customer.first_name, customer.last_name]
    .map((part) => (typeof part === 'string' ? part.trim().replace(/\s+/g, ' ') : ''))
    .filter(Boolean)
  if (parts.length === 0) return null
  return parts.join(' ').slice(0, MAX_CRISP_NICKNAME_LENGTH)
}

/**
 * Bootstraps `window.$crisp` and `window.CRISP_WEBSITE_ID` BEFORE `l.js` loads,
 * enabling Scheme A native-bubble suppression (`chat:hide` + lifecycle handlers).
 *
 * Strictly emits ONLY official UI controls (`safe`, `chat:hide`, `chat:show`,
 * `chat:open`, `chat:close`, `session:reset`, `on` listeners) and `user:email` /
 * `user:nickname`. Never modifies Crisp segments or custom session metadata.
 */
export function bootstrapCrisp(
  websiteId: string | null | undefined,
  overrides?: CrispRuntimeOverrides
): boolean {
  const validId = parseCrispWebsiteId(websiteId)
  if (!validId) return false
  const win = resolveWindow(overrides)
  if (!win) return false

  const state = getOrCreateRuntimeState(win)
  ensureCrispQueue(win)
  win.CRISP_WEBSITE_ID = validId

  if (!state.bootstrapped) {
    state.bootstrapped = true
    state.websiteId = validId
    pushCrispCommand(win, ['safe', true])
    pushCrispCommand(win, ['do', 'chat:hide'])
  }

  if (!state.listenersBound) {
    state.listenersBound = true

    pushCrispCommand(win, [
      'on',
      'session:loaded',
      () => {
        state.sessionLoaded = true
        if (!state.chatOpen && !state.pendingOpen) {
          pushCrispCommand(win, ['do', 'chat:hide'])
        }
      },
    ])

    pushCrispCommand(win, [
      'on',
      'chat:opened',
      () => {
        state.chatOpen = true
        state.pendingOpen = false
        state.unreadCount = 0
        emitUiStateChange(state)
      },
    ])

    pushCrispCommand(win, [
      'on',
      'chat:closed',
      () => {
        state.chatOpen = false
        state.pendingOpen = false
        pushCrispCommand(win, ['do', 'chat:hide'])
        emitUiStateChange(state)
      },
    ])

    pushCrispCommand(win, [
      'on',
      'message:received',
      () => {
        if (!state.chatOpen) {
          state.unreadCount += 1
          if (!state.pendingOpen) {
            pushCrispCommand(win, ['do', 'chat:hide'])
          }
          emitUiStateChange(state)
        }
      },
    ])
  }

  return true
}

/**
 * Injects `https://client.crisp.chat/l.js` asynchronously at most once per document
 * (`id="d4u-crisp-script"`, `referrerPolicy="no-referrer"`).
 */
export function injectCrispScript(
  websiteId: string | null | undefined,
  overrides?: CrispRuntimeOverrides
): boolean {
  const validId = parseCrispWebsiteId(websiteId)
  if (!validId) return false
  const win = resolveWindow(overrides)
  const doc = resolveDocument(overrides)
  if (!win || !doc) return false

  if (!bootstrapCrisp(validId, overrides)) {
    return false
  }

  const state = getOrCreateRuntimeState(win)
  if (state.scriptRequested) {
    return true
  }

  const existing =
    doc.getElementById(CRISP_SCRIPT_ID) ||
    doc.querySelector(`script[${CRISP_SCRIPT_ATTR}="true"]`)
  if (existing) {
    state.scriptRequested = true
    return true
  }

  const script = doc.createElement('script')
  script.id = CRISP_SCRIPT_ID
  script.src = CRISP_SCRIPT_URL
  script.async = true
  script.referrerPolicy = 'no-referrer'
  script.setAttribute(CRISP_SCRIPT_ATTR, 'true')

  const container = doc.head ?? doc.documentElement
  if (!container) return false
  container.appendChild(script)
  state.scriptRequested = true
  return true
}

/**
 * Hides any already-bootstrapped Crisp chat box when SPA-navigating onto an
 * excluded payment redirect/callback route. Never initializes Crisp on its own.
 */
export function hideCrispForExcludedRoute(
  overrides?: CrispRuntimeOverrides
): void {
  const win = resolveWindow(overrides)
  if (!win) return
  const state = win[CRISP_RUNTIME_SYMBOL]
  if (!state?.bootstrapped) return
  state.chatOpen = false
  state.pendingOpen = false
  pushCrispCommand(win, ['do', 'chat:close'])
  pushCrispCommand(win, ['do', 'chat:hide'])
  emitUiStateChange(state)
}

/**
 * Reveals and opens the Crisp Live Chat box under Scheme A.
 * If `l.js` has not yet finished loading, queues `chat:show` + `chat:open`
 * onto `window.$crisp` immediately so Crisp opens as soon as it initializes.
 */
export function openCrispChat(overrides?: CrispRuntimeOverrides): boolean {
  const websiteId = resolveCrispWebsiteId(overrides?.env)
  if (!websiteId) return false
  const win = resolveWindow(overrides)
  if (!win) return false

  const currentPath = win.location?.pathname ?? '/'
  if (isCrispExcludedRoute(currentPath)) {
    return false
  }

  if (!injectCrispScript(websiteId, overrides)) {
    return false
  }

  const state = getOrCreateRuntimeState(win)
  state.pendingOpen = true
  state.unreadCount = 0
  emitUiStateChange(state)

  pushCrispCommand(win, ['do', 'chat:show'])
  pushCrispCommand(win, ['do', 'chat:open'])
  return true
}

/**
 * Synchronizes signed-in customer identity (`user:email` and optional `user:nickname`)
 * to Crisp with strict deduplication, account-switch reset, and logout session isolation.
 *
 * - Same customer re-renders: zero duplicate `$crisp.push` calls.
 * - Switching from Customer A to Customer B on a shared browser: resets Crisp session
 *   (`["do", "session:reset", [false]]` + `["do", "chat:hide"]`) before binding Customer B.
 * - Logging out after an authenticated session: resets Crisp session without reloading
 *   the page and re-applies `["do", "chat:hide"]`.
 * - Anonymous visitors who never signed in: untouched (never wipes anonymous chat).
 */
export function syncCrispCustomerIdentity(
  customer: CrispCustomerIdentityInput | null,
  overrides?: CrispRuntimeOverrides
): boolean {
  const win = resolveWindow(overrides)
  if (!win) return false

  const state = win[CRISP_RUNTIME_SYMBOL]
  if (!state?.bootstrapped) {
    return false
  }

  const email = formatCrispCustomerEmail(customer?.email)
  if (email) {
    const nickname = formatCrispCustomerNickname(customer)

    if (state.syncedEmail !== null && state.syncedEmail !== email) {
      state.syncedEmail = null
      state.syncedNickname = null
      state.chatOpen = false
      state.pendingOpen = false
      state.unreadCount = 0
      pushCrispCommand(win, ['do', 'session:reset', [false]])
      pushCrispCommand(win, ['do', 'chat:hide'])
      emitUiStateChange(state)
    }

    let changed = false
    if (state.syncedEmail !== email) {
      pushCrispCommand(win, ['set', 'user:email', [email]])
      state.syncedEmail = email
      changed = true
    }
    if (nickname && state.syncedNickname !== nickname) {
      pushCrispCommand(win, ['set', 'user:nickname', [nickname]])
      state.syncedNickname = nickname
      changed = true
    }

    writeAuthMarker(win, true)
    return changed
  }

  const hadAuthenticatedSession =
    state.syncedEmail !== null || readAuthMarker(win)
  if (!hadAuthenticatedSession) {
    return false
  }

  state.syncedEmail = null
  state.syncedNickname = null
  state.chatOpen = false
  state.pendingOpen = false
  state.unreadCount = 0
  writeAuthMarker(win, false)
  pushCrispCommand(win, ['do', 'session:reset', [false]])
  pushCrispCommand(win, ['do', 'chat:hide'])
  emitUiStateChange(state)
  return true
}

/**
 * Synchronous auth hook called by `account-api.ts` on sign-in / profile update.
 * Strict no-op when Crisp is disabled or not yet bootstrapped on the page.
 */
export function notifyCrispCustomerAuthenticated(
  customer: CrispCustomerIdentityInput | null | undefined,
  overrides?: CrispRuntimeOverrides
): void {
  if (!customer) return
  syncCrispCustomerIdentity(customer, overrides)
}

/**
 * Synchronous auth hook called by `account-api.ts` on sign-out so Crisp resets
 * immediately before any client navigation to `/account/login`.
 * Strict no-op when Crisp is disabled or not bootstrapped on the page.
 */
export function notifyCrispCustomerLoggedOut(
  overrides?: CrispRuntimeOverrides
): void {
  syncCrispCustomerIdentity(null, overrides)
}

export function subscribeCrispUiState(listener: () => void): () => void {
  uiListeners.add(listener)
  return () => {
    uiListeners.delete(listener)
  }
}

export function getCrispUiSnapshot(
  overrides?: CrispRuntimeOverrides
): CrispUiSnapshot {
  const win = resolveWindow(overrides)
  const state = win?.[CRISP_RUNTIME_SYMBOL]
  return state ? state.snapshot : DEFAULT_SERVER_UI_SNAPSHOT
}

export function getCrispServerUiSnapshot(): CrispUiSnapshot {
  return DEFAULT_SERVER_UI_SNAPSHOT
}

export function resetCrispRuntimeForTests(
  overrides?: CrispRuntimeOverrides
): void {
  const win = resolveWindow(overrides)
  if (win) {
    delete win[CRISP_RUNTIME_SYMBOL]
    delete win.$crisp
    delete win.CRISP_WEBSITE_ID
    writeAuthMarker(win, false)
  }
  uiListeners.clear()
}
