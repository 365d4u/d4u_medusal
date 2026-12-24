export const CRISP_SCRIPT_URL = 'https://client.crisp.chat/l.js'
export const CRISP_SCRIPT_ID = 'd4u-crisp-script'
export const CRISP_SCRIPT_ATTR = 'data-d4u-crisp'
export const CRISP_SESSION_STATE_STORAGE_KEY = 'd4u_crisp_session_v1'
export const CRISP_AUTH_MARKER_STORAGE_KEY = 'd4u_crisp_authed_v1'
export const CRISP_MAX_SCRIPT_LOAD_ATTEMPTS = 3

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
 * Hard-isolated payment, checkout, checkout-resume, and tracking routes where
 * Crisp and the contact-channels hub MUST NEVER fetch, load `client.crisp.chat/l.js`,
 * probe `/account/api/auth/session`, issue `_d4u_sms_seed`, or render chat controls.
 * All other public storefront routes remain eligible subject to runtime config.
 */
export const CRISP_EXCLUDED_PATH_PREFIXES = [
  '/pay',
  '/payit',
  '/checkout',
  '/account/checkout-resume',
  '/account/preview-orders',
  '/preview/landing',
  '/preview/category',
  '/tracking',
] as const

export const CRISP_REVOCATION_RELOAD_GUARD_KEY = 'd4u.crisp.revoked_reload.v1'
export const CRISP_REVOCATION_RELOAD_COOLDOWN_MS = 5_000

/**
 * Routes where anonymous payment/checkout isolation forbids automatic
 * `/account/api/auth/session` probes even when Crisp is enabled.
 */
const CRISP_NO_SESSION_PROBE_PREFIXES = [
  '/pay',
  '/payit',
  '/checkout',
  '/account/checkout-resume',
  '/account/preview-orders',
  '/preview/landing',
  '/preview/category',
  '/tracking',
] as const

const CRISP_RUNTIME_SYMBOL = Symbol.for('d4u.web.crisp.runtime.v1')
const CRISP_HISTORY_GUARD_SYMBOL = Symbol.for('d4u.web.crisp.historyGuard.v1')
const CRISP_BOUNDARY_NAV_SYMBOL = Symbol.for('d4u.web.crisp.boundaryNav.v1')
const LEGACY_UNKNOWN_FINGERPRINT = '__legacy_authed__'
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
    origin?: string
    pathname?: string
    assign?: (url: string) => void
    replace?: (url: string) => void
    reload?: () => void
  }
  history?: {
    pushState?: (data: unknown, unused: string, url?: string | URL | null) => void
    replaceState?: (data: unknown, unused: string, url?: string | URL | null) => void
  }
  addEventListener?: (type: string, listener: (ev: Event) => void) => void
  removeEventListener?: (type: string, listener: (ev: Event) => void) => void
  localStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  sessionStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  [CRISP_RUNTIME_SYMBOL]?: CrispRuntimeState
  [CRISP_HISTORY_GUARD_SYMBOL]?: boolean
  [CRISP_BOUNDARY_NAV_SYMBOL]?: boolean
}

export interface CrispScriptElementLike {
  id: string
  src: string
  async: boolean
  referrerPolicy: string
  onload?: ((this: unknown, ev?: unknown) => unknown) | null
  onerror?: ((this: unknown, ev?: unknown) => unknown) | null
  setAttribute(name: string, value: string): void
  remove?: () => void
  parentNode?: { removeChild?: (node: unknown) => unknown } | null
}

export interface CrispDocumentLike {
  head?: { appendChild(node: unknown): unknown } | null
  documentElement?: { appendChild(node: unknown): unknown } | null
  getElementById(id: string): unknown
  querySelector(selector: string): unknown
  querySelectorAll?: (selector: string) => ArrayLike<unknown>
  createElement(tag: string): CrispScriptElementLike
  addEventListener?: (
    type: string,
    listener: (ev: Event) => void,
    options?: boolean | AddEventListenerOptions
  ) => void
  removeEventListener?: (
    type: string,
    listener: (ev: Event) => void,
    options?: boolean | EventListenerOptions
  ) => void
}

export interface CrispRuntimeOverrides {
  env?: Record<string, string | undefined>
  getWindow?: () => CrispBrowserWindow | null
  getDocument?: () => CrispDocumentLike | null
}

export interface CrispCustomerIdentityInput {
  id?: string | null
  email?: string | null
  first_name?: string | null
  last_name?: string | null
}

export interface CrispUiSnapshot {
  unreadCount: number
  chatOpen: boolean
  loadFailed: boolean
  canRetryLoad: boolean
}

export interface PersistedCrispSessionState {
  fp: string | null
  pr: boolean
}

export type CrispOwnershipStatus = 'verified' | 'pending'

export interface CrispRuntimeConfig {
  enabled: boolean
  websiteId: string | null
}

export interface CrispRuntimeState {
  websiteId: string | null
  runtimeEnabled: boolean
  runtimeWebsiteId: string | null
  bootstrapped: boolean
  scriptRequested: boolean
  scriptLoaded: boolean
  scriptLoadAttempts: number
  sdkReady: boolean
  loadFailed: boolean
  listenersBound: boolean
  sessionLoaded: boolean
  chatOpen: boolean
  pendingOpen: boolean
  preLoadOpenQueued: boolean
  deferredOpenRequested: boolean
  ownershipStatus: CrispOwnershipStatus
  resetQueuedForCurrentSdk: boolean
  unreadCount: number
  syncedEmail: string | null
  syncedFingerprint: string | null
  syncedNickname: string | null
  snapshot: CrispUiSnapshot
}

const DEFAULT_SERVER_UI_SNAPSHOT: CrispUiSnapshot = Object.freeze({
  unreadCount: 0,
  chatOpen: false,
  loadFailed: false,
  canRetryLoad: true,
})

const uiListeners = new Set<() => void>()
let localSessionNotificationDepth = 0

/**
 * Wraps same-tab `notifySessionChanged()` calls that immediately follow an
 * authoritative synchronous `notifyCrispCustomerAuthenticated` or
 * `notifyCrispCustomerLoggedOut` call so `CrispChatProvider`'s cross-tab
 * invalidation listener does not undo the just-applied local auth state.
 */
export function runWithLocalCrispSessionNotification<T>(fn: () => T): T {
  localSessionNotificationDepth += 1
  try {
    return fn()
  } finally {
    localSessionNotificationDepth -= 1
  }
}

export function isInLocalCrispSessionNotification(): boolean {
  return localSessionNotificationDepth > 0
}

// Standard FIPS 180-4 SHA-256 constants for synchronous non-PII client fingerprinting.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function encodeUtf8Bytes(input: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(input)
  }
  const bytes: number[] = []
  for (let i = 0; i < input.length; i += 1) {
    let code = input.charCodeAt(i)
    if (code < 0x80) {
      bytes.push(code)
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(++i)
      code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      )
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    }
  }
  return new Uint8Array(bytes)
}

function sha256HexSync(input: string): string {
  const bytes = encodeUtf8Bytes(input)
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const buf = new Uint8Array(paddedLen)
  buf.set(bytes)
  buf[bytes.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19
  const w = new Uint32Array(64)

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 =
        ((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^
        ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^
        (w[i - 15]! >>> 3)
      const s1 =
        ((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^
        ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^
        (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7

    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0

      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('')
}

/**
 * Computes an opaque, non-PII customer fingerprint from a normalized email so
 * cross-document account changes (A -> B or A -> anonymous) are detected reliably
 * without ever writing plaintext email or raw customer IDs to `localStorage`.
 */
export function computeCrispAccountFingerprint(
  rawEmail: string | null | undefined
): string | null {
  const email = formatCrispCustomerEmail(rawEmail)
  if (!email) return null
  return `fp_${sha256HexSync(`d4u:crisp:v1:${email}`).slice(0, 32)}`
}

function createFreshRuntimeState(): CrispRuntimeState {
  return {
    websiteId: null,
    runtimeEnabled: false,
    runtimeWebsiteId: null,
    bootstrapped: false,
    scriptRequested: false,
    scriptLoaded: false,
    scriptLoadAttempts: 0,
    sdkReady: false,
    loadFailed: false,
    listenersBound: false,
    sessionLoaded: false,
    chatOpen: false,
    pendingOpen: false,
    preLoadOpenQueued: false,
    deferredOpenRequested: false,
    ownershipStatus: 'verified',
    resetQueuedForCurrentSdk: false,
    unreadCount: 0,
    syncedEmail: null,
    syncedFingerprint: null,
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
  const canRetryLoad =
    state.sdkReady ||
    state.scriptLoaded ||
    state.scriptLoadAttempts < CRISP_MAX_SCRIPT_LOAD_ATTEMPTS
  if (
    state.snapshot.unreadCount === state.unreadCount &&
    state.snapshot.chatOpen === state.chatOpen &&
    state.snapshot.loadFailed === state.loadFailed &&
    state.snapshot.canRetryLoad === canRetryLoad
  ) {
    return
  }
  state.snapshot = Object.freeze({
    unreadCount: state.unreadCount,
    chatOpen: state.chatOpen,
    loadFailed: state.loadFailed,
    canRetryLoad,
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

export function readPersistedCrispSessionState(
  overrides?: CrispRuntimeOverrides
): PersistedCrispSessionState {
  const win = resolveWindow(overrides)
  if (!win) return { fp: null, pr: false }
  return readPersistedSessionStateFromWindow(win)
}

function readPersistedSessionStateFromWindow(
  win: CrispBrowserWindow
): PersistedCrispSessionState {
  try {
    const raw = win.localStorage?.getItem(CRISP_SESSION_STATE_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const fp =
          typeof parsed.fp === 'string' && parsed.fp.trim()
            ? parsed.fp.trim()
            : null
        const pr = parsed.pr === true
        return { fp, pr }
      }
    }
    if (win.localStorage?.getItem(CRISP_AUTH_MARKER_STORAGE_KEY) === '1') {
      return { fp: LEGACY_UNKNOWN_FINGERPRINT, pr: false }
    }
  } catch {
    // Ignore restricted storage or malformed entries.
  }
  return { fp: null, pr: false }
}

function writePersistedSessionState(
  win: CrispBrowserWindow,
  next: PersistedCrispSessionState
): void {
  try {
    win.localStorage?.removeItem(CRISP_AUTH_MARKER_STORAGE_KEY)
    if (next.fp === null && !next.pr) {
      win.localStorage?.removeItem(CRISP_SESSION_STATE_STORAGE_KEY)
    } else {
      win.localStorage?.setItem(
        CRISP_SESSION_STATE_STORAGE_KEY,
        JSON.stringify({ fp: next.fp, pr: next.pr })
      )
    }
  } catch {
    // Ignore restricted storage environments (private browsing / sandboxed iframes).
  }
}

function hasPriorPersistedSession(persisted: PersistedCrispSessionState): boolean {
  return persisted.fp !== null || persisted.pr
}

/**
 * Marks that Crisp's live SDK has actually initialized and drained `window.$crisp`
 * (invoked ONLY from `session:loaded` / `chat:opened`, never merely `script.onload`).
 * Clears persisted `pendingReset` (`pr: false`) only once the SDK has consumed it.
 */
function markCrispSdkConsumedQueue(
  win: CrispBrowserWindow,
  state: CrispRuntimeState
): void {
  state.scriptLoaded = true
  state.sdkReady = true
  state.loadFailed = false
  state.preLoadOpenQueued = false
  if (state.resetQueuedForCurrentSdk) {
    const persisted = readPersistedSessionStateFromWindow(win)
    if (persisted.pr) {
      writePersistedSessionState(win, { fp: persisted.fp, pr: false })
    }
  }
  emitUiStateChange(state)
}

function executeCrispSessionReset(
  win: CrispBrowserWindow,
  state: CrispRuntimeState,
  nextFingerprint: string | null
): void {
  state.syncedEmail = null
  state.syncedFingerprint = null
  state.syncedNickname = null
  state.chatOpen = false
  state.pendingOpen = false
  state.preLoadOpenQueued = false
  state.unreadCount = 0

  if (state.bootstrapped) {
    pushCrispCommand(win, ['do', 'session:reset', [false]])
    pushCrispCommand(win, ['do', 'chat:hide'])
    state.resetQueuedForCurrentSdk = true
  }

  // Only clear pendingReset when the live Crisp SDK has ALREADY initialized and
  // consumed the reset (never merely after script.onload before queue drain).
  const resetConsumedLive =
    state.bootstrapped &&
    state.sdkReady &&
    (!Array.isArray(win.$crisp) || state.sessionLoaded)
  writePersistedSessionState(win, {
    fp: nextFingerprint,
    pr: !resetConsumedLive,
  })
  emitUiStateChange(state)
}

function flushDeferredOpenIfRequested(
  win: CrispBrowserWindow,
  state: CrispRuntimeState
): void {
  if (!state.deferredOpenRequested) return
  state.deferredOpenRequested = false
  if (state.loadFailed && !state.sdkReady) return
  if (state.chatOpen) return
  if (!state.sdkReady && state.preLoadOpenQueued) return

  state.pendingOpen = true
  if (!state.sdkReady) {
    state.preLoadOpenQueued = true
  }
  pushCrispCommand(win, ['do', 'chat:show'])
  pushCrispCommand(win, ['do', 'chat:open'])
  emitUiStateChange(state)
}

/**
 * Reads a Crisp Website ID ONLY from an explicitly passed `env` object (e.g. unit tests).
 * Intentionally avoids reading any build-time public env var directly so Next.js never
 * inlines a Crisp Website ID into client-side `.next/static/chunks/*.js` bundles.
 * Real browser sessions obtain the website ID strictly from `GET /shop/api/runtime-config`
 * when Crisp is enabled.
 */
export function readPublicCrispWebsiteId(
  env?: Record<string, string | undefined>
): string | undefined {
  return env ? env['NEXT_PUBLIC_CRISP_WEBSITE_ID'] : undefined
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

/**
 * Strictly parses the JSON body returned by `GET /shop/api/runtime-config`.
 * Only enables Crisp when `crisp_enabled === true` AND `crisp_website_id`
 * is a valid 36-char UUID; any other payload fails closed to disabled.
 */
export function parseCrispRuntimeConfig(raw: unknown): CrispRuntimeConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: false, websiteId: null }
  }
  const record = raw as Record<string, unknown>
  if (record.crisp_enabled !== true) {
    return { enabled: false, websiteId: null }
  }
  const websiteId = parseCrispWebsiteId(record.crisp_website_id)
  if (!websiteId) {
    return { enabled: false, websiteId: null }
  }
  return { enabled: true, websiteId }
}

/**
 * Stores the active runtime Crisp toggle config on the current browser document.
 * Defaults to disabled until `GET /shop/api/runtime-config` explicitly enables it.
 */
export function setCrispRuntimeConfig(
  config: CrispRuntimeConfig,
  overrides?: CrispRuntimeOverrides
): CrispRuntimeConfig {
  const validId =
    config.enabled === true ? parseCrispWebsiteId(config.websiteId) : null
  const normalized: CrispRuntimeConfig = validId
    ? { enabled: true, websiteId: validId }
    : { enabled: false, websiteId: null }
  const win = resolveWindow(overrides)
  if (!win) return normalized
  const state = getOrCreateRuntimeState(win)
  state.runtimeEnabled = normalized.enabled
  state.runtimeWebsiteId = normalized.websiteId
  emitUiStateChange(state)
  return normalized
}

export function getActiveCrispRuntimeConfig(
  overrides?: CrispRuntimeOverrides
): CrispRuntimeConfig {
  const win = resolveWindow(overrides)
  if (!win) return { enabled: false, websiteId: null }
  const state = win[CRISP_RUNTIME_SYMBOL]
  if (!state?.runtimeEnabled) {
    return { enabled: false, websiteId: null }
  }
  const validId = parseCrispWebsiteId(state.runtimeWebsiteId)
  if (!validId) {
    return { enabled: false, websiteId: null }
  }
  return { enabled: true, websiteId: validId }
}

export function normalizeCrispPathname(
  pathname: string | null | undefined
): string {
  if (typeof pathname !== 'string') return ''
  const trimmed = pathname.trim().toLowerCase()
  if (!trimmed) return ''
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? ''
  if (!withoutQuery) return ''
  const withLeadingSlash = (
    withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`
  ).replace(/\/{2,}/g, '/')
  if (withLeadingSlash === '/') return '/'
  return withLeadingSlash.replace(/\/+$/, '') || '/'
}

function matchesRoutePrefix(normalizedPath: string, prefix: string): boolean {
  return normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`)
}

/**
 * Returns `true` on hard-isolated payment, checkout, checkout-resume, and
 * tracking routes (`/pay*`, `/payit*`, `/checkout*`, `/account/checkout-resume*`,
 * `/tracking*`) where Crisp and the contact-channels hub MUST NEVER load or run.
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
 * AND the current route is permitted (public storefront, `/shop`, `/product/*`,
 * `/cart`, `/account/*` except `/account/checkout-resume`, `/contact`, and policy
 * pages; never `/pay*`, `/payit*`, `/checkout*`, `/account/checkout-resume*`, or
 * `/tracking*`).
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
 * a signed-in customer's email/nickname. Always returns `false` on `/pay*`,
 * `/payit*`, and excluded routes.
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
 * enabling Scheme A native-bubble suppression (`chat:hide` + lifecycle handlers)
 * and honoring any cross-document `pendingReset` flag from prior logout / failure.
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

    const persisted = readPersistedSessionStateFromWindow(win)
    state.ownershipStatus = hasPriorPersistedSession(persisted)
      ? 'pending'
      : 'verified'

    pushCrispCommand(win, ['safe', true])
    pushCrispCommand(win, ['do', 'chat:hide'])

    if (persisted.pr) {
      pushCrispCommand(win, ['do', 'session:reset', [false]])
      pushCrispCommand(win, ['do', 'chat:hide'])
      state.resetQueuedForCurrentSdk = true
    }
  }

  if (!state.listenersBound) {
    state.listenersBound = true

    pushCrispCommand(win, [
      'on',
      'session:loaded',
      () => {
        state.sessionLoaded = true
        markCrispSdkConsumedQueue(win, state)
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
        state.deferredOpenRequested = false
        state.preLoadOpenQueued = false
        state.unreadCount = 0
        markCrispSdkConsumedQueue(win, state)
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
 * Injects `https://client.crisp.chat/l.js` asynchronously (`id="d4u-crisp-script"`,
 * `referrerPolicy="no-referrer"`) with error recovery and bounded retry (max 3 attempts).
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
  if (state.sdkReady || state.scriptLoaded || state.scriptRequested) {
    return true
  }

  if (state.scriptLoadAttempts >= CRISP_MAX_SCRIPT_LOAD_ATTEMPTS) {
    state.loadFailed = true
    emitUiStateChange(state)
    return false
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

  script.onload = () => {
    // Script download succeeded, but DO NOT clear `pendingReset` here: wait until
    // Crisp's live SDK actually drains `window.$crisp` and invokes `session:loaded`.
    state.scriptLoaded = true
    state.loadFailed = false
    emitUiStateChange(state)
  }

  script.onerror = () => {
    state.scriptLoaded = false
    state.sdkReady = false
    state.scriptRequested = false
    state.loadFailed = true
    state.pendingOpen = false
    try {
      script.remove?.()
    } catch {
      // Ignore removal errors on synthetic/detached DOM nodes.
    }
    emitUiStateChange(state)
  }

  const container = doc.head ?? doc.documentElement
  if (!container) return false

  state.scriptLoadAttempts += 1
  state.scriptRequested = true
  state.loadFailed = false
  container.appendChild(script)
  emitUiStateChange(state)
  return true
}

function removeCrispScriptElements(doc: CrispDocumentLike | null): void {
  if (!doc) return
  const removeNode = (node: unknown) => {
    if (!node || typeof node !== 'object') return
    const el = node as CrispScriptElementLike
    try {
      if (typeof el.remove === 'function') {
        el.remove()
      } else if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
        el.parentNode.removeChild(el)
      }
    } catch {
      // Ignore DOM removal errors.
    }
  }
  try {
    if (typeof doc.querySelectorAll === 'function') {
      const nodes = doc.querySelectorAll(`script[${CRISP_SCRIPT_ATTR}="true"], #${CRISP_SCRIPT_ID}`)
      for (let i = 0; i < nodes.length; i += 1) {
        removeNode(nodes[i])
      }
    } else {
      removeNode(doc.getElementById(CRISP_SCRIPT_ID))
      removeNode(doc.querySelector(`script[${CRISP_SCRIPT_ATTR}="true"]`))
    }
  } catch {
    // Ignore selector errors.
  }
}

/**
 * Returns `true` when Crisp has been bootstrapped, injected, or has any
 * `<script data-d4u-crisp>` / `window.$crisp` / `CRISP_WEBSITE_ID` presence
 * in the current document.
 */
export function isCrispActiveInDocument(
  overrides?: CrispRuntimeOverrides
): boolean {
  const win = resolveWindow(overrides)
  const doc = resolveDocument(overrides)
  if (!win) return false
  const state = win[CRISP_RUNTIME_SYMBOL]
  if (
    state?.bootstrapped ||
    state?.scriptRequested ||
    state?.scriptLoaded ||
    state?.sdkReady
  ) {
    return true
  }
  if (
    typeof win.$crisp !== 'undefined' ||
    typeof win.CRISP_WEBSITE_ID !== 'undefined'
  ) {
    return true
  }
  if (doc) {
    if (
      doc.getElementById(CRISP_SCRIPT_ID) ||
      doc.querySelector(`script[${CRISP_SCRIPT_ATTR}="true"]`)
    ) {
      return true
    }
  }
  return false
}

/**
 * Tears down Crisp in the current document prior to crossing into an excluded
 * payment route (`/pay*`, `/payit*`, `/checkout/callback`, `/checkout/return`):
 * closes & hides any live UI, removes pending `<script>` elements, and deletes
 * `window.CRISP_WEBSITE_ID` so an in-flight loader cannot initialize on a token route.
 */
export function teardownCrispForPaymentIsolation(
  overrides?: CrispRuntimeOverrides
): boolean {
  const win = resolveWindow(overrides)
  const doc = resolveDocument(overrides)
  if (!win) return false

  const wasActive = isCrispActiveInDocument(overrides)
  const state = win[CRISP_RUNTIME_SYMBOL]
  if (state) {
    state.runtimeEnabled = false
    state.runtimeWebsiteId = null
    state.unreadCount = 0
    state.chatOpen = false
    state.pendingOpen = false
    state.deferredOpenRequested = false
    state.preLoadOpenQueued = false
    state.loadFailed = false
    state.scriptRequested = false
    state.scriptLoaded = false
    if (state.bootstrapped) {
      pushCrispCommand(win, ['do', 'chat:close'])
      pushCrispCommand(win, ['do', 'chat:hide'])
    }
    emitUiStateChange(state)
  }

  removeCrispScriptElements(doc)
  try {
    delete win.CRISP_WEBSITE_ID
  } catch {
    win.CRISP_WEBSITE_ID = undefined
  }
  return wasActive
}

function canTriggerRevocationReload(
  win: CrispBrowserWindow,
  nowMs: number
): boolean {
  if (win[CRISP_BOUNDARY_NAV_SYMBOL]) return false
  try {
    const raw = win.sessionStorage?.getItem(CRISP_REVOCATION_RELOAD_GUARD_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as { at?: unknown }
      if (
        typeof parsed?.at === 'number' &&
        Number.isFinite(parsed.at) &&
        nowMs - parsed.at >= 0 &&
        nowMs - parsed.at < CRISP_REVOCATION_RELOAD_COOLDOWN_MS
      ) {
        return false
      }
    }
  } catch {
    // Restricted sessionStorage still allows a single reload guarded by CRISP_BOUNDARY_NAV_SYMBOL.
  }
  return true
}

function recordRevocationReloadGuard(
  win: CrispBrowserWindow,
  nowMs: number
): void {
  try {
    win.sessionStorage?.setItem(
      CRISP_REVOCATION_RELOAD_GUARD_KEY,
      JSON.stringify({ at: nowMs })
    )
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

/**
 * Same-tab ON -> OFF (or website ID change / local ON expiry) revocation:
 * 1. Synchronously denies further chat actions, clears UI/unread/deferred opens,
 *    closes & hides chat, removes `<script>` tags, and clears `CRISP_WEBSITE_ID`.
 * 2. When the current document ALREADY requested/bootstrapped the Crisp SDK,
 *    performs a single clean full-document reload (protected by a session-scoped
 *    cooldown loop guard) so already-executed third-party JS & WebSockets cannot linger.
 */
export function revokeCrispRuntime(
  options: { reloadIfSdkLoaded?: boolean; nowMs?: number } = {},
  overrides?: CrispRuntimeOverrides
): { wasSdkActive: boolean; triggeredReload: boolean } {
  const win = resolveWindow(overrides)
  if (!win) return { wasSdkActive: false, triggeredReload: false }

  const wasSdkActive = teardownCrispForPaymentIsolation(overrides)
  const shouldReload = options.reloadIfSdkLoaded !== false
  if (!shouldReload || !wasSdkActive) {
    return { wasSdkActive, triggeredReload: false }
  }

  const nowMs =
    typeof options.nowMs === 'number' && Number.isFinite(options.nowMs)
      ? options.nowMs
      : Date.now()
  if (
    canTriggerRevocationReload(win, nowMs) &&
    typeof win.location?.reload === 'function'
  ) {
    recordRevocationReloadGuard(win, nowMs)
    win[CRISP_BOUNDARY_NAV_SYMBOL] = true
    win.location.reload()
    return { wasSdkActive, triggeredReload: true }
  }

  return { wasSdkActive, triggeredReload: false }
}

/**
 * Hides and tears down any active Crisp instance when transitioning onto an
 * excluded payment route. Never initializes Crisp on its own.
 */
export function hideCrispForExcludedRoute(
  overrides?: CrispRuntimeOverrides
): void {
  teardownCrispForPaymentIsolation(overrides)
}

function resolveBidirectionalBoundaryTarget(
  rawTarget: string | URL | null | undefined,
  win: CrispBrowserWindow,
  overrides?: CrispRuntimeOverrides
): { resolved: URL; teardownCrisp: boolean } | null {
  if (rawTarget == null) return null
  const str = typeof rawTarget === 'string' ? rawTarget.trim() : String(rawTarget).trim()
  if (!str) return null
  const origin = win.location?.origin
  if (!origin || !/^https?:\/\/[^/\s]+$/i.test(origin)) return null

  const currentPath = win.location?.pathname || '/'
  const currentlyExcluded = isCrispExcludedRoute(currentPath)
  const crispActive = isCrispActiveInDocument(overrides)

  let resolved: URL
  try {
    resolved = new URL(str, `${origin}${currentPath}`)
  } catch {
    return null
  }
  if (resolved.origin.toLowerCase() !== origin.toLowerCase()) {
    return null
  }

  const targetExcluded = isCrispExcludedRoute(resolved.pathname)

  // Direction 1: Unconditionally entering an excluded payment route from ANY non-excluded
  // route (even while /shop/api/runtime-config is still in-flight or Crisp is disabled)
  // MUST cross a clean full-document boundary so normal pages and payment pages NEVER
  // share browser SPA document history.
  if (!currentlyExcluded && targetExcluded) {
    return { resolved, teardownCrisp: crispActive }
  }

  // Direction 2: Leaving an excluded payment route to any non-excluded route.
  // Forces a clean full-document navigation so payment URLs and Crisp-bearing
  // pages never share document history (preventing Back/popstate races with in-flight l.js).
  if (currentlyExcluded && !targetExcluded) {
    return { resolved, teardownCrisp: crispActive }
  }

  return null
}

/**
 * Enforces a clean full-document boundary when the current document already has
 * Crisp active/in-flight and enters an excluded payment route (e.g. via `popstate`
 * or route commit). Tears down Crisp and reloads into a fresh Crisp-free document.
 */
export function enforceCrispPaymentDocumentBoundary(
  pathname: string | null | undefined,
  overrides?: CrispRuntimeOverrides
): boolean {
  const win = resolveWindow(overrides)
  if (!win) return false
  // A hard full-document boundary navigation (assign/replace) is already underway;
  // never abort it with a redundant reload of the unloading document.
  if (win[CRISP_BOUNDARY_NAV_SYMBOL]) return true
  if (!isCrispExcludedRoute(pathname)) return false
  if (!isCrispActiveInDocument(overrides)) return false

  teardownCrispForPaymentIsolation(overrides)
  // Only reload when the browser URL itself has actually transitioned to an excluded
  // payment route (e.g. via popstate); never reload while still on the source page.
  if (
    isCrispExcludedRoute(win.location?.pathname) &&
    typeof win.location?.reload === 'function'
  ) {
    win[CRISP_BOUNDARY_NAV_SYMBOL] = true
    win.location.reload()
    return true
  }
  return false
}

/**
 * Installs bidirectional full-document payment-route isolation guards whenever Crisp is enabled:
 * 1. Capture-phase click guard intercepting same-origin `<a href>` links BOTH when
 *    entering `/pay*`, `/payit*`, `/checkout/callback`, or `/checkout/return` from a
 *    Crisp-bearing document AND when leaving an excluded payment route to any non-excluded route.
 * 2. `history.pushState` / `history.replaceState` boundary guard enforcing the same
 *    bidirectional full-document boundary BEFORE the URL mutates so payment URLs and
 *    Crisp-bearing pages never share document history.
 * 3. `popstate` guard reloading into a clean Crisp-free document if Back/Forward ever
 *    re-enters an excluded payment route from a Crisp-bearing document.
 */
export function installCrispPaymentNavigationGuard(
  overrides?: CrispRuntimeOverrides
): () => void {
  const win = resolveWindow(overrides)
  const doc = resolveDocument(overrides)
  if (!win || !doc) return () => {}

  const onCaptureClick = (rawEvent: Event) => {
    try {
      const event = rawEvent as MouseEvent
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return
      }

      const target = event.target as Element | null
      const anchor =
        target && typeof target.closest === 'function'
          ? (target.closest('a[href]') as HTMLAnchorElement | null)
          : null
      if (!anchor) return

      const anchorTarget = (anchor.getAttribute('target') ?? '').trim().toLowerCase()
      if (anchorTarget && anchorTarget !== '_self') return
      if (anchor.hasAttribute('download')) return

      const rawHref = anchor.getAttribute('href')
      const boundary = resolveBidirectionalBoundaryTarget(rawHref, win, overrides)
      if (!boundary) return

      event.preventDefault()
      if (typeof event.stopImmediatePropagation === 'function') {
        event.stopImmediatePropagation()
      } else {
        event.stopPropagation()
      }
      if (boundary.teardownCrisp) {
        teardownCrispForPaymentIsolation(overrides)
      }
      if (typeof win.location?.assign === 'function') {
        win[CRISP_BOUNDARY_NAV_SYMBOL] = true
        win.location.assign(boundary.resolved.href)
      }
    } catch {
      // Never block normal clicks if URL resolution fails unexpectedly.
    }
  }

  const onPopState = () => {
    try {
      enforceCrispPaymentDocumentBoundary(win.location?.pathname, overrides)
    } catch {
      // Ignore navigation errors in restricted runtimes.
    }
  }

  doc.addEventListener?.('click', onCaptureClick, true)
  win.addEventListener?.('popstate', onPopState)

  let restoreHistory: (() => void) | null = null
  const historyObj = win.history
  if (
    historyObj &&
    !win[CRISP_HISTORY_GUARD_SYMBOL] &&
    typeof historyObj.pushState === 'function' &&
    typeof historyObj.replaceState === 'function'
  ) {
    const origPushState = historyObj.pushState
    const origReplaceState = historyObj.replaceState

    const wrappedPushState = function (
      this: unknown,
      data: unknown,
      unused: string,
      url?: string | URL | null
    ) {
      if (url != null) {
        const boundary = resolveBidirectionalBoundaryTarget(url, win, overrides)
        if (boundary) {
          if (boundary.teardownCrisp) {
            teardownCrispForPaymentIsolation(overrides)
          }
          if (typeof win.location?.assign === 'function') {
            win[CRISP_BOUNDARY_NAV_SYMBOL] = true
            win.location.assign(boundary.resolved.href)
            return
          }
        }
      }
      return origPushState.call(this, data, unused, url)
    }

    const wrappedReplaceState = function (
      this: unknown,
      data: unknown,
      unused: string,
      url?: string | URL | null
    ) {
      if (url != null) {
        const boundary = resolveBidirectionalBoundaryTarget(url, win, overrides)
        if (boundary) {
          if (boundary.teardownCrisp) {
            teardownCrispForPaymentIsolation(overrides)
          }
          if (typeof win.location?.replace === 'function') {
            win[CRISP_BOUNDARY_NAV_SYMBOL] = true
            win.location.replace(boundary.resolved.href)
            return
          }
        }
      }
      return origReplaceState.call(this, data, unused, url)
    }

    win[CRISP_HISTORY_GUARD_SYMBOL] = true
    historyObj.pushState = wrappedPushState
    historyObj.replaceState = wrappedReplaceState

    restoreHistory = () => {
      if (historyObj.pushState === wrappedPushState) {
        historyObj.pushState = origPushState
      }
      if (historyObj.replaceState === wrappedReplaceState) {
        historyObj.replaceState = origReplaceState
      }
      delete win[CRISP_HISTORY_GUARD_SYMBOL]
    }
  }

  return () => {
    doc.removeEventListener?.('click', onCaptureClick, true)
    win.removeEventListener?.('popstate', onPopState)
    restoreHistory?.()
  }
}

/**
 * Reveals and opens the Crisp Live Chat box under Scheme A.
 *
 * - On fresh never-signed-in guests: opens immediately (queueing `chat:show` +
 *   `chat:open` even before `l.js` finishes loading, without stacking duplicates).
 * - When a prior authenticated customer marker or `pendingReset` exists and session
 *   ownership is still unverified: defers `chat:show` + `chat:open` until ownership
 *   is verified and any required `session:reset` finishes.
 * - Unread count is NOT cleared optimistically here; it clears upon `chat:opened`.
 * - If `l.js` previously failed to load, retries up to `CRISP_MAX_SCRIPT_LOAD_ATTEMPTS`;
 *   returns `false` once retries are exhausted so the UI stays on fallback channels.
 */
export function openCrispChat(overrides?: CrispRuntimeOverrides): boolean {
  const win = resolveWindow(overrides)
  if (!win) return false

  const state = getOrCreateRuntimeState(win)
  const websiteId = overrides?.env
    ? resolveCrispWebsiteId(overrides.env)
    : state.runtimeEnabled
      ? parseCrispWebsiteId(state.runtimeWebsiteId)
      : null
  if (!websiteId) return false

  const currentPath = win.location?.pathname ?? '/'
  if (isCrispExcludedRoute(currentPath)) {
    return false
  }

  if (!injectCrispScript(websiteId, overrides)) {
    return false
  }

  if (state.ownershipStatus === 'pending') {
    state.deferredOpenRequested = true
    emitUiStateChange(state)
    return true
  }

  if (!state.sdkReady && state.preLoadOpenQueued) {
    state.pendingOpen = true
    emitUiStateChange(state)
    return true
  }

  state.pendingOpen = true
  if (!state.sdkReady) {
    state.preLoadOpenQueued = true
  }
  pushCrispCommand(win, ['do', 'chat:show'])
  pushCrispCommand(win, ['do', 'chat:open'])
  emitUiStateChange(state)
  return true
}

/**
 * Synchronizes signed-in customer identity (`user:email` and optional `user:nickname`)
 * to Crisp with strict deduplication, cross-document account-switch reset,
 * persistent `pendingReset` script-failure recovery, and deferred-open flushing.
 */
export function syncCrispCustomerIdentity(
  customer: CrispCustomerIdentityInput | null,
  overrides?: CrispRuntimeOverrides
): boolean {
  const win = resolveWindow(overrides)
  if (!win) return false

  const persisted = readPersistedSessionStateFromWindow(win)
  const state = win[CRISP_RUNTIME_SYMBOL]
  const email = formatCrispCustomerEmail(customer?.email)

  if (!state?.bootstrapped) {
    // Even if Crisp is not bootstrapped on the current document (e.g. excluded `/pay*`
    // route or script load failure), still record `pendingReset` on sign-out so the
    // next Crisp-enabled document resets prior customer history reliably.
    if (!email && hasPriorPersistedSession(persisted)) {
      writePersistedSessionState(win, { fp: null, pr: true })
      return true
    }
    return false
  }

  if (email) {
    const fingerprint = computeCrispAccountFingerprint(email)!
    const nickname = formatCrispCustomerNickname(customer)

    const priorFingerprint = state.syncedFingerprint ?? persisted.fp
    const switchedAccount =
      priorFingerprint !== null && priorFingerprint !== fingerprint
    const needsPendingReset = persisted.pr && !state.resetQueuedForCurrentSdk

    let changed = false

    if (switchedAccount || needsPendingReset) {
      executeCrispSessionReset(win, state, fingerprint)
      changed = true
    } else {
      // Same customer across reload or fresh sign-in from anonymous guest:
      // keep pr:true only if a boot-time reset is still awaiting live SDK consumption.
      const keepPendingReset = persisted.pr && !state.sdkReady
      writePersistedSessionState(win, { fp: fingerprint, pr: keepPendingReset })
    }

    if (state.syncedEmail !== email) {
      pushCrispCommand(win, ['set', 'user:email', [email]])
      state.syncedEmail = email
      state.syncedFingerprint = fingerprint
      changed = true
    }
    if (nickname && state.syncedNickname !== nickname) {
      pushCrispCommand(win, ['set', 'user:nickname', [nickname]])
      state.syncedNickname = nickname
      changed = true
    }

    state.ownershipStatus = 'verified'
    flushDeferredOpenIfRequested(win, state)
    return changed
  }

  const hadAuthenticatedSession =
    state.syncedEmail !== null ||
    state.syncedFingerprint !== null ||
    hasPriorPersistedSession(persisted)

  if (!hadAuthenticatedSession) {
    state.ownershipStatus = 'verified'
    flushDeferredOpenIfRequested(win, state)
    return false
  }

  // If boot already queued `session:reset` for `persisted.pr` and no new email was bound
  // on this document, avoid pushing a duplicate reset; just ensure storage stays accurate.
  if (
    state.syncedEmail === null &&
    state.syncedFingerprint === null &&
    persisted.fp === null &&
    persisted.pr &&
    state.resetQueuedForCurrentSdk
  ) {
    if (state.sdkReady) {
      writePersistedSessionState(win, { fp: null, pr: false })
    }
    state.ownershipStatus = 'verified'
    flushDeferredOpenIfRequested(win, state)
    return false
  }

  executeCrispSessionReset(win, state, null)
  state.ownershipStatus = 'verified'
  flushDeferredOpenIfRequested(win, state)
  return true
}

/**
 * Fail-closed handler when `/account/api/auth/session` fails (5xx / network error):
 * - If a prior authenticated customer marker or `pendingReset` exists: isolates the
 *   prior session via `session:reset` + `chat:hide` so a stale authenticated chat
 *   can never be exposed, then flushes any deferred open on a fresh anonymous session.
 * - If the visitor is a genuinely fresh never-signed-in guest: preserves anonymous
 *   chat with zero resets.
 */
export function handleCrispSessionProbeFailure(
  overrides?: CrispRuntimeOverrides
): boolean {
  const win = resolveWindow(overrides)
  if (!win) return false

  const state = win[CRISP_RUNTIME_SYMBOL]
  const persisted = readPersistedSessionStateFromWindow(win)
  const hadPriorAuth =
    Boolean(state?.syncedEmail) ||
    Boolean(state?.syncedFingerprint) ||
    hasPriorPersistedSession(persisted)

  if (!hadPriorAuth) {
    if (state) {
      state.ownershipStatus = 'verified'
      flushDeferredOpenIfRequested(win, state)
    }
    return false
  }

  if (!state?.bootstrapped) {
    writePersistedSessionState(win, { fp: null, pr: true })
    return true
  }

  if (
    state.syncedEmail === null &&
    state.syncedFingerprint === null &&
    persisted.fp === null &&
    persisted.pr &&
    state.resetQueuedForCurrentSdk
  ) {
    if (state.sdkReady) {
      writePersistedSessionState(win, { fp: null, pr: false })
    }
    state.ownershipStatus = 'verified'
    flushDeferredOpenIfRequested(win, state)
    return false
  }

  executeCrispSessionReset(win, state, null)
  state.ownershipStatus = 'verified'
  flushDeferredOpenIfRequested(win, state)
  return true
}

/**
 * Handles cross-tab or external session change notifications regardless of the
 * current route (including `/pay/*` where network probes are forbidden).
 *
 * Immediately isolates any authenticated Crisp session in this tab, persists
 * `pendingReset` if needed, and marks ownership `'pending'` so returning to any
 * permitted route re-verifies identity cleanly before opening chat.
 */
export function handleCrispExternalSessionInvalidation(
  overrides?: CrispRuntimeOverrides
): void {
  const win = resolveWindow(overrides)
  if (!win) return

  const persisted = readPersistedSessionStateFromWindow(win)
  const state = win[CRISP_RUNTIME_SYMBOL]
  const hadAuth =
    Boolean(state?.syncedEmail) ||
    Boolean(state?.syncedFingerprint) ||
    hasPriorPersistedSession(persisted)

  if (!state?.bootstrapped) {
    if (hadAuth) {
      writePersistedSessionState(win, { fp: null, pr: true })
    }
    return
  }

  state.deferredOpenRequested = false

  if (hadAuth) {
    // If another tab already switched to a different account (writing fpB to storage),
    // preserve that newer fingerprint instead of clobbering it with null.
    const preservedOtherAccountFp =
      state.syncedFingerprint !== null &&
      persisted.fp !== null &&
      persisted.fp !== state.syncedFingerprint
        ? persisted.fp
        : null
    state.ownershipStatus = 'pending'
    executeCrispSessionReset(win, state, preservedOtherAccountFp)
    return
  }

  // Previously anonymous tab receiving cross-tab login signal: mark ownership pending
  // only if storage now holds another tab's authenticated fingerprint or pending reset.
  const latest = readPersistedSessionStateFromWindow(win)
  if (hasPriorPersistedSession(latest)) {
    state.ownershipStatus = 'pending'
  }
}

/**
 * Synchronous auth hook called by `account-api.ts` on verified sign-in or
 * non-stale profile update. Strict no-op when Crisp is disabled or unbootstrapped.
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
 * immediately (and persists `pendingReset` if `l.js` failed or is not loaded).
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
    delete win[CRISP_BOUNDARY_NAV_SYMBOL]
    delete win.$crisp
    delete win.CRISP_WEBSITE_ID
    writePersistedSessionState(win, { fp: null, pr: false })
    try {
      win.sessionStorage?.removeItem(CRISP_REVOCATION_RELOAD_GUARD_KEY)
    } catch {
      // Ignore restricted sessionStorage errors.
    }
  }
  uiListeners.clear()
}
