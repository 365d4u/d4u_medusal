import {
  ADDRESS_FIELD_ORDER,
  codePointLength,
  type CheckoutAddressShape,
} from './checkout-validation.ts'

export type CheckoutDraftKind = 'card' | 'invoice' | 'deposit' | 'cart'

export interface DepositBriefDraft {
  metal_preference: string
  size_note: string
  preferred_contact: string
  notes: string
}

export interface CheckoutDraftMeta {
  provider?: string
  orderNote?: string
  includeNote?: boolean
  orderNotificationConsent?: boolean
  saveAddressToAccount?: boolean
  depositBrief?: DepositBriefDraft
}

export interface CheckoutDraft {
  email: string
  shipping: CheckoutAddressShape
  sameAddress: boolean
  billing?: CheckoutAddressShape
  provider?: string
  orderNote?: string
  includeNote?: boolean
  orderNotificationConsent?: boolean
  saveAddressToAccount?: boolean
  depositBrief?: DepositBriefDraft
}

export interface SaveCheckoutDraftOptions {
  onGenChanged?: () => void
}

export interface SaveCheckoutDraftResult {
  saved: boolean
  genChanged: boolean
}

export const DRAFT_DEPOSIT_BRIEF_LIMITS = {
  metal_preference: 100,
  size_note: 100,
  preferred_contact: 160,
  notes: 1000,
} as const

export const DRAFT_ORDER_NOTE_MAX_CODE_POINTS = 500

export const ALLOWED_DRAFT_PROVIDERS: ReadonlySet<string> = new Set([
  'paypal_ppcp',
  'paypal_pay_in_4',
  'ocean_card',
  'ocean_applepay',
  'klarna',
  'afterpay',
  'pp_paypal_paypal',
  'pp_oceanpayment_oceanpayment',
  'pp_oceanpayment-applepay_oceanpayment',
  'pp_oceanpayment-klarna_oceanpayment',
  'pp_oceanpayment-afterpay_oceanpayment',
])

type NonceIndex = {
  nonce: string
  exp: number
  authSignal?: string | null
  minRev?: number
  genTag?: string
  noteOffRev?: number
  pendingSaveAt?: number
}

const LEGACY_INDEX_KEY = 'd4u_checkout_draft_v1'
const PRESERVED_LEGACY_INDEX_KEY = 'd4u_draft_legacy_v2'
const NONCE_KEY_PREFIX = 'd4u_draft_nonce_v2:'
const LEGACY_PLAINTEXT_PREFIX = 'd4u_form_draft_v2:'
// Must stay 100% identical to SESSION_SYNC_STORAGE_KEY in store-api.ts (P0-1).
const SESSION_SYNC_STORAGE_KEY = 'd4u_auth_session_signal_v1'
const DRAFT_TTL_MS = 900_000
const KEEPALIVE_GRACE_MS = 3_000
const KEEPALIVE_RETRY_DELAYS_MS = [150, 300, 500] as const
const MAX_STORED_NONCES = 12
const NONCE_RE = /^[A-Za-z0-9_-]{43}$/
const GEN_TAG_RE = /^[0-9a-f]{16}$/
const PATH = '/pay/api/checkout-draft'
const ADDRESS_MAX_LENGTHS: Record<(typeof ADDRESS_FIELD_ORDER)[number], number> = {
  country_code: 10,
  first_name: 200,
  last_name: 200,
  address_1: 500,
  address_2: 250,
  city: 500,
  province: 200,
  postal_code: 200,
  phone: 200,
}

let expiryTimer: ReturnType<typeof setTimeout> | undefined
let draftEpoch = 0
const scopeSaveSeq = new Map<string, number>()
const scopeLastRev = new Map<string, number>()
const scopeGenTag = new Map<string, string>()
const scopeAbortControllers = new Map<string, AbortController>()
const genChangedListeners = new Set<() => void>()

export function subscribeDraftGenChanged(listener: () => void): () => void {
  genChangedListeners.add(listener)
  return () => {
    genChangedListeners.delete(listener)
  }
}

// Pure-JS synchronous SHA-256 (FIPS 180-4) so storage keys are 0ms synchronous,
// cryptographically collision-resistant, work in HTTP/HTTPS WebViews, and never
// store raw payment/invoice tokens in sessionStorage keys.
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

export function sha256HexSync(input: string): string {
  const bytes = new TextEncoder().encode(input)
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
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3)
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0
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

function normalizeTarget(kind: CheckoutDraftKind, target: string): string {
  const trimmed = target.trim()
  return kind === 'deposit' ? trimmed.toLowerCase() : trimmed
}

export function checkoutDraftStorageKey(kind: CheckoutDraftKind, target: string): string {
  const normalized = normalizeTarget(kind, target)
  const digest = sha256HexSync(`${kind}:${normalized}`).slice(0, 24)
  return `${NONCE_KEY_PREFIX}${kind}:${digest}`
}

function boundedFieldString(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f<>]/g, '').slice(0, max)
}

function safeNoteString(value: unknown, maxCodePoints: number): string {
  if (typeof value !== 'string') return ''
  const cleaned = value.replace(/[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
  if (codePointLength(cleaned) <= maxCodePoints) return cleaned
  return Array.from(cleaned).slice(0, maxCodePoints).join('')
}

// Never serialize component state, form elements, card numbers, CVV, expiry,
// payment tokens, or SDK responses — strictly copy allowlisted keys only.
function sanitizeAddress(input: unknown): CheckoutAddressShape {
  const source =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {}
  const out = {} as CheckoutAddressShape
  for (const key of ADDRESS_FIELD_ORDER) {
    out[key] = boundedFieldString(source[key], ADDRESS_MAX_LENGTHS[key])
  }
  return out
}

function sanitizeDepositBrief(input: unknown): DepositBriefDraft | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const src = input as Record<string, unknown>
  const brief: DepositBriefDraft = {
    metal_preference: safeNoteString(src.metal_preference, DRAFT_DEPOSIT_BRIEF_LIMITS.metal_preference),
    size_note: safeNoteString(src.size_note, DRAFT_DEPOSIT_BRIEF_LIMITS.size_note),
    preferred_contact: safeNoteString(src.preferred_contact, DRAFT_DEPOSIT_BRIEF_LIMITS.preferred_contact),
    notes: safeNoteString(src.notes, DRAFT_DEPOSIT_BRIEF_LIMITS.notes),
  }
  if (
    !brief.metal_preference.trim() &&
    !brief.size_note.trim() &&
    !brief.preferred_contact.trim() &&
    !brief.notes.trim()
  ) {
    return undefined
  }
  return brief
}

function sanitizeDraft(input: CheckoutDraft): CheckoutDraft {
  const sameAddress = input.sameAddress !== false
  const shipping = sanitizeAddress(input.shipping)
  const billing = !sameAddress && input.billing ? sanitizeAddress(input.billing) : undefined
  const provider =
    typeof input.provider === 'string' && ALLOWED_DRAFT_PROVIDERS.has(input.provider)
      ? input.provider
      : undefined
  const orderNote =
    typeof input.orderNote === 'string'
      ? safeNoteString(input.orderNote, DRAFT_ORDER_NOTE_MAX_CODE_POINTS)
      : undefined
  const includeNote = typeof input.includeNote === 'boolean' ? input.includeNote : undefined
  const orderNotificationConsent =
    typeof input.orderNotificationConsent === 'boolean'
      ? input.orderNotificationConsent
      : undefined
  const saveAddressToAccount =
    typeof input.saveAddressToAccount === 'boolean'
      ? input.saveAddressToAccount
      : undefined
  const depositBrief = sanitizeDepositBrief(input.depositBrief)

  return {
    email: boundedFieldString(input.email, 254),
    shipping,
    sameAddress,
    ...(billing ? { billing } : {}),
    ...(provider ? { provider } : {}),
    ...(orderNote !== undefined ? { orderNote } : {}),
    ...(includeNote !== undefined ? { includeNote } : {}),
    ...(orderNotificationConsent !== undefined ? { orderNotificationConsent } : {}),
    ...(saveAddressToAccount !== undefined ? { saveAddressToAccount } : {}),
    ...(depositBrief ? { depositBrief } : {}),
  }
}

function extractMeta(draft: CheckoutDraft): CheckoutDraftMeta | undefined {
  const meta: CheckoutDraftMeta = {}
  if (draft.provider && ALLOWED_DRAFT_PROVIDERS.has(draft.provider)) {
    meta.provider = draft.provider
  }
  if (typeof draft.orderNote === 'string') {
    meta.orderNote = safeNoteString(draft.orderNote, DRAFT_ORDER_NOTE_MAX_CODE_POINTS)
  }
  if (typeof draft.includeNote === 'boolean') {
    meta.includeNote = draft.includeNote
  }
  if (typeof draft.orderNotificationConsent === 'boolean') {
    meta.orderNotificationConsent = draft.orderNotificationConsent
  }
  if (typeof draft.saveAddressToAccount === 'boolean') {
    meta.saveAddressToAccount = draft.saveAddressToAccount
  }
  if (draft.depositBrief) {
    meta.depositBrief = draft.depositBrief
  }
  return Object.keys(meta).length > 0 ? meta : undefined
}

function isAddressPopulated(addr?: CheckoutAddressShape): boolean {
  if (!addr) return false
  return (
    ADDRESS_FIELD_ORDER.some((k) => k !== 'country_code' && Boolean(addr[k]?.trim())) ||
    (Boolean(addr.country_code?.trim()) && addr.country_code.trim().toUpperCase() !== 'US')
  )
}

export function hasMeaningfulCheckoutDraft(form: CheckoutDraft): boolean {
  if (form.email?.trim()) return true
  if (isAddressPopulated(form.shipping)) return true
  if (form.sameAddress === false) return true
  if (isAddressPopulated(form.billing)) return true
  if (form.includeNote === true || Boolean(form.orderNote?.trim())) return true
  if (form.orderNotificationConsent === false) return true
  if (form.saveAddressToAccount === false) return true
  if (sanitizeDepositBrief(form.depositBrief)) return true
  if (typeof form.provider === 'string' && ALLOWED_DRAFT_PROVIDERS.has(form.provider)) return true
  return false
}

function getSessionStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null
    return window.sessionStorage
  } catch {
    return null
  }
}

function readSessionSignal(): string | null | undefined {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return undefined
    return window.localStorage.getItem(SESSION_SYNC_STORAGE_KEY)
  } catch {
    return undefined
  }
}

function hasOpener(): boolean {
  try {
    return typeof window !== 'undefined' && Boolean(window.opener)
  } catch {
    return true
  }
}

function generateCryptoNonce(): string | null {
  try {
    if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
      return null
    }
    const bytes = new Uint8Array(32)
    crypto.getRandomValues(bytes)
    let binary = ''
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i])
    }
    const encoded = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
    return NONCE_RE.test(encoded) ? encoded : null
  } catch {
    return null
  }
}

function parseNonceIndex(raw: string | null): NonceIndex | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<NonceIndex> | null
    if (
      parsed &&
      typeof parsed.nonce === 'string' &&
      NONCE_RE.test(parsed.nonce) &&
      typeof parsed.exp === 'number' &&
      Number.isSafeInteger(parsed.exp)
    ) {
      const authSignal =
        parsed.authSignal === null ||
        (typeof parsed.authSignal === 'string' && parsed.authSignal.length <= 512)
          ? parsed.authSignal
          : undefined
      const minRev =
        typeof parsed.minRev === 'number' &&
        Number.isSafeInteger(parsed.minRev) &&
        parsed.minRev > 0
          ? parsed.minRev
          : undefined
      const genTag =
        typeof parsed.genTag === 'string' && GEN_TAG_RE.test(parsed.genTag)
          ? parsed.genTag
          : undefined
      const noteOffRev =
        typeof parsed.noteOffRev === 'number' &&
        Number.isSafeInteger(parsed.noteOffRev) &&
        parsed.noteOffRev > 0
          ? parsed.noteOffRev
          : undefined
      const pendingSaveAt =
        typeof parsed.pendingSaveAt === 'number' &&
        Number.isSafeInteger(parsed.pendingSaveAt) &&
        parsed.pendingSaveAt > 0
          ? parsed.pendingSaveAt
          : undefined
      return {
        nonce: parsed.nonce,
        exp: parsed.exp,
        ...(authSignal !== undefined ? { authSignal } : {}),
        ...(minRev !== undefined ? { minRev } : {}),
        ...(genTag !== undefined ? { genTag } : {}),
        ...(noteOffRev !== undefined ? { noteOffRev } : {}),
        ...(pendingSaveAt !== undefined ? { pendingSaveAt } : {}),
      }
    }
  } catch {
    // Ignore malformed entry.
  }
  return null
}

function safeRemoveItem(storage: Storage, key: string): void {
  try {
    storage.removeItem(key)
  } catch {
    // Ignore restricted WebView / private mode storage errors.
  }
}

function collectStorageKeys(storage: Storage): string[] {
  const keys: string[] = []
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (key) keys.push(key)
    }
  } catch {
    // Ignore restricted storage errors.
  }
  return keys
}

// Collect all keys before removing any so in-place deletion never skips entries (P2-1).
export function pruneCheckoutDraftIndices(storage: Storage, nowMs = Date.now()): void {
  try {
    const allKeys = collectStorageKeys(storage)
    const liveScoped: Array<{ key: string; exp: number }> = []
    for (const key of allKeys) {
      if (key.startsWith(LEGACY_PLAINTEXT_PREFIX)) {
        storage.removeItem(key)
        continue
      }
      if (key === LEGACY_INDEX_KEY || key === PRESERVED_LEGACY_INDEX_KEY) {
        const legacy = parseNonceIndex(storage.getItem(key))
        if (!legacy || legacy.exp <= nowMs) {
          storage.removeItem(key)
        }
        continue
      }
      if (!key.startsWith(NONCE_KEY_PREFIX)) continue
      const parsed = parseNonceIndex(storage.getItem(key))
      if (!parsed || parsed.exp <= nowMs) {
        storage.removeItem(key)
        continue
      }
      liveScoped.push({ key, exp: parsed.exp })
    }
    if (liveScoped.length > MAX_STORED_NONCES) {
      liveScoped.sort((a, b) => a.exp - b.exp)
      for (const stale of liveScoped.slice(0, liveScoped.length - MAX_STORED_NONCES)) {
        storage.removeItem(stale.key)
      }
    }
  } catch {
    // Ignore restricted WebView storage errors.
  }
}

function findScopeOwningNonce(storage: Storage, nonce: string): string | null {
  try {
    const keys = collectStorageKeys(storage)
    for (const key of keys) {
      if (!key.startsWith(NONCE_KEY_PREFIX)) continue
      const entry = parseNonceIndex(storage.getItem(key))
      if (entry && entry.nonce === nonce) return key
    }
  } catch {
    // Ignore storage errors.
  }
  return null
}

function readLegacyIndex(storage: Storage): NonceIndex | null {
  try {
    return parseNonceIndex(storage.getItem(LEGACY_INDEX_KEY))
  } catch {
    return null
  }
}

function readPreservedLegacyIndex(storage: Storage): NonceIndex | null {
  try {
    return parseNonceIndex(storage.getItem(PRESERVED_LEGACY_INDEX_KEY))
  } catch {
    return null
  }
}

function readScopedIndex(storage: Storage, key: string): NonceIndex | null {
  try {
    return parseNonceIndex(storage.getItem(key))
  } catch {
    return null
  }
}

// Re-schedules automatically after sweeping the earliest batch so subsequent expiries
// are also pruned proactively (P2-1).
export function scheduleNextExpiryCleanup(storage: Storage): void {
  clearTimeout(expiryTimer)
  expiryTimer = undefined
  try {
    const nowMs = Date.now()
    let soonestExp = Infinity
    for (const key of collectStorageKeys(storage)) {
      if (
        key !== LEGACY_INDEX_KEY &&
        key !== PRESERVED_LEGACY_INDEX_KEY &&
        !key.startsWith(NONCE_KEY_PREFIX)
      ) {
        continue
      }
      const parsed = parseNonceIndex(storage.getItem(key))
      if (parsed && parsed.exp > nowMs && parsed.exp < soonestExp) {
        soonestExp = parsed.exp
      }
    }
    if (Number.isFinite(soonestExp)) {
      const delay = Math.max(0, Math.min(DRAFT_TTL_MS, soonestExp - nowMs) + 50)
      expiryTimer = setTimeout(() => {
        expiryTimer = undefined
        const s = getSessionStorage()
        if (s) {
          pruneCheckoutDraftIndices(s, Date.now())
          scheduleNextExpiryCleanup(s)
        }
      }, delay)
      if (
        expiryTimer &&
        typeof expiryTimer === 'object' &&
        typeof (expiryTimer as { unref?: () => void }).unref === 'function'
      ) {
        ;(expiryTimer as { unref: () => void }).unref()
      }
    }
  } catch {
    // Ignore storage/timer errors.
  }
}

function serializeScopedIndex(index: NonceIndex): string {
  return JSON.stringify({
    nonce: index.nonce,
    exp: index.exp,
    ...(index.authSignal !== undefined ? { authSignal: index.authSignal } : {}),
    ...(typeof index.minRev === 'number' && Number.isSafeInteger(index.minRev) && index.minRev > 0
      ? { minRev: index.minRev }
      : {}),
    ...(typeof index.genTag === 'string' && GEN_TAG_RE.test(index.genTag)
      ? { genTag: index.genTag }
      : {}),
    ...(typeof index.noteOffRev === 'number' &&
    Number.isSafeInteger(index.noteOffRev) &&
    index.noteOffRev > 0
      ? { noteOffRev: index.noteOffRev }
      : {}),
    ...(typeof index.pendingSaveAt === 'number' &&
    Number.isSafeInteger(index.pendingSaveAt) &&
    index.pendingSaveAt > 0
      ? { pendingSaveAt: index.pendingSaveAt }
      : {}),
  })
}

function writeScopedNonce(
  storage: Storage,
  key: string,
  index: NonceIndex,
  nowMs = Date.now()
): boolean {
  try {
    storage.setItem(key, serializeScopedIndex(index))
    // Keep legacy key strictly `{ nonce, exp }` for backward compatibility with Item 464 assertions.
    storage.setItem(LEGACY_INDEX_KEY, JSON.stringify({ nonce: index.nonce, exp: index.exp }))
    storage.removeItem(PRESERVED_LEGACY_INDEX_KEY)
    pruneCheckoutDraftIndices(storage, nowMs)
    scheduleNextExpiryCleanup(storage)
    return true
  } catch {
    return false
  }
}

function removeLegacyIfMatchingOrOrphan(storage: Storage, removedNonces: ReadonlySet<string>) {
  try {
    const legacy = readLegacyIndex(storage)
    if (!legacy) {
      storage.removeItem(LEGACY_INDEX_KEY)
    } else if (removedNonces.has(legacy.nonce) || !findScopeOwningNonce(storage, legacy.nonce)) {
      storage.removeItem(LEGACY_INDEX_KEY)
    }
    const preserved = readPreservedLegacyIndex(storage)
    if (!preserved) {
      storage.removeItem(PRESERVED_LEGACY_INDEX_KEY)
    } else if (removedNonces.has(preserved.nonce)) {
      storage.removeItem(PRESERVED_LEGACY_INDEX_KEY)
    }
  } catch {
    // Ignore storage errors.
  }
}

function allocateNextDraftRev(key: string, existing: NonceIndex | null): number {
  const next =
    Math.max(scopeLastRev.get(key) ?? 0, existing?.minRev ?? 0, existing?.noteOffRev ?? 0) + 1
  scopeLastRev.set(key, next)
  return next
}

function extractGenTag(body: unknown, headerGenTag: string | null): string | undefined {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const bodyTag = (body as Record<string, unknown>).gen_tag
    if (typeof bodyTag === 'string' && GEN_TAG_RE.test(bodyTag)) {
      return bodyTag
    }
  }
  if (headerGenTag && GEN_TAG_RE.test(headerGenTag)) {
    return headerGenTag
  }
  return undefined
}

async function postWithStatus(
  body: object,
  timeout: number,
  externalSignal?: AbortSignal,
  keepalive = true
): Promise<{
  status: number
  body: unknown
  preserved: boolean
  genChanged: boolean
  genTag: string | null
} | null> {
  const controller = new AbortController()
  const onExternalAbort = () => controller.abort()
  if (externalSignal) {
    if (externalSignal.aborted) return null
    externalSignal.addEventListener('abort', onExternalAbort, { once: true })
  }
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const res = await fetch(PATH, {
      method: 'POST',
      mode: 'same-origin',
      credentials: 'same-origin',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify(body),
      signal: controller.signal,
      ...(keepalive ? { keepalive: true } : {}),
    })
    const preserved = res.headers?.get?.('x-d4u-draft-preserved') === '1'
    const genChanged = res.headers?.get?.('x-d4u-draft-gen-changed') === '1'
    const rawHeaderGenTag = res.headers?.get?.('x-d4u-draft-gen-tag') ?? null
    const genTag = rawHeaderGenTag && GEN_TAG_RE.test(rawHeaderGenTag) ? rawHeaderGenTag : null
    if (res.status === 200) {
      return { status: 200, body: await res.json(), preserved, genChanged, genTag }
    }
    return { status: res.status, body: null, preserved, genChanged, genTag }
  } catch {
    // Optional recovery must never prevent or replay a payment.
    return null
  } finally {
    clearTimeout(timer)
    externalSignal?.removeEventListener('abort', onExternalAbort)
  }
}

function abortPendingSave(key?: string) {
  if (key) {
    const ctrl = scopeAbortControllers.get(key)
    if (ctrl) {
      ctrl.abort()
      scopeAbortControllers.delete(key)
    }
    return
  }
  for (const ctrl of scopeAbortControllers.values()) {
    ctrl.abort()
  }
  scopeAbortControllers.clear()
}

export function clearLocalCheckoutDraftIndices(): void {
  draftEpoch += 1
  clearTimeout(expiryTimer)
  expiryTimer = undefined
  scopeLastRev.clear()
  scopeGenTag.clear()
  const storage = getSessionStorage()
  if (storage) {
    try {
      const keys = collectStorageKeys(storage)
      for (const key of keys) {
        if (
          key === LEGACY_INDEX_KEY ||
          key === PRESERVED_LEGACY_INDEX_KEY ||
          key.startsWith(NONCE_KEY_PREFIX) ||
          key.startsWith(LEGACY_PLAINTEXT_PREFIX)
        ) {
          storage.removeItem(key)
        }
      }
    } catch {
      // Ignore storage errors.
    }
  }
}

function handleGenChangedSignal(onGenChanged?: () => void) {
  clearLocalCheckoutDraftIndices()
  try {
    onGenChanged?.()
  } catch {
    // Isolate caller errors.
  }
  for (const listener of Array.from(genChangedListeners)) {
    try {
      listener()
    } catch {
      // Isolate listener errors.
    }
  }
}

export function getStoredDraftGenTag(kind: CheckoutDraftKind, target: string): string | null {
  const normalizedTarget = normalizeTarget(kind, target)
  if (!normalizedTarget) return null
  const key = checkoutDraftStorageKey(kind, normalizedTarget)
  const storage = getSessionStorage()
  if (storage) {
    const scoped = readScopedIndex(storage, key)
    if (scoped && scoped.exp > Date.now() && scoped.genTag) {
      return scoped.genTag
    }
  }
  return scopeGenTag.get(key) ?? null
}

export async function verifyCheckoutDraftGeneration(
  expectedGenTag: string,
  options?: SaveCheckoutDraftOptions
): Promise<boolean> {
  if (!GEN_TAG_RE.test(expectedGenTag)) return true
  const res = await postWithStatus(
    { action: 'verify_gen', expected_gen_tag: expectedGenTag },
    2500,
    undefined,
    false
  )
  if (res?.genChanged) {
    handleGenChangedSignal(options?.onGenChanged)
    return false
  }
  return Boolean(res && res.status === 200)
}

export function hasStoredDraftKind(kind: CheckoutDraftKind): boolean {
  const storage = getSessionStorage()
  if (!storage) return false
  const nowMs = Date.now()
  pruneCheckoutDraftIndices(storage, nowMs)
  const prefix = `${NONCE_KEY_PREFIX}${kind}:`
  try {
    for (const key of collectStorageKeys(storage)) {
      if (key.startsWith(prefix)) return true
    }
    const legacy = readLegacyIndex(storage) ?? readPreservedLegacyIndex(storage)
    if (legacy && legacy.exp > nowMs && !findScopeOwningNonce(storage, legacy.nonce)) {
      return true
    }
  } catch {
    // Ignore storage errors.
  }
  return false
}

export function clearCheckoutDraftsByKind(kind: CheckoutDraftKind): void {
  draftEpoch += 1
  const prefix = `${NONCE_KEY_PREFIX}${kind}:`
  const storage = getSessionStorage()
  if (storage) {
    try {
      const removedNonces = new Set<string>()
      const keys = collectStorageKeys(storage)
      for (const key of keys) {
        if (key.startsWith(prefix) || key.startsWith(`${LEGACY_PLAINTEXT_PREFIX}${kind}:`)) {
          const existing = readScopedIndex(storage, key)
          if (existing) removedNonces.add(existing.nonce)
          storage.removeItem(key)
          scopeLastRev.delete(key)
          scopeGenTag.delete(key)
        }
      }
      removeLegacyIfMatchingOrOrphan(storage, removedNonces)
    } catch {
      // Ignore storage errors.
    }
  }
  void postWithStatus({ action: 'clear', kind }, 3000)
}

export function clearCheckoutDraft(scope?: { kind: CheckoutDraftKind; target: string }): void {
  draftEpoch += 1
  const storage = getSessionStorage()
  if (scope) {
    const normalizedTarget = normalizeTarget(scope.kind, scope.target)
    if (normalizedTarget) {
      const key = checkoutDraftStorageKey(scope.kind, normalizedTarget)
      scopeSaveSeq.set(key, (scopeSaveSeq.get(key) ?? 0) + 1)
      scopeLastRev.delete(key)
      scopeGenTag.delete(key)
      if (storage) {
        try {
          const removedNonces = new Set<string>()
          const existing = readScopedIndex(storage, key)
          if (existing) removedNonces.add(existing.nonce)
          storage.removeItem(key)
          removeLegacyIfMatchingOrOrphan(storage, removedNonces)
        } catch {
          // Ignore storage errors.
        }
      }
      void postWithStatus({ action: 'clear', kind: scope.kind, target: normalizedTarget }, 3000)
      return
    }
  }

  // Global clear (logout / session switch / revocation): remove every draft nonce,
  // expire both draft cookies, and rotate server-side __Secure-d4u_draft_gen_v1.
  clearLocalCheckoutDraftIndices()
  void postWithStatus({ action: 'clear' }, 3000)
}

function buildSavePayload(
  kind: CheckoutDraftKind,
  normalizedTarget: string,
  sanitized: CheckoutDraft,
  options?: { nonce?: string; rev?: number; expectedGenTag?: string }
): Record<string, unknown> {
  const meta = extractMeta(sanitized)
  const contact = {
    email: sanitized.email,
    shipping: sanitized.shipping,
    sameAddress: sanitized.sameAddress,
    ...(!sanitized.sameAddress && sanitized.billing ? { billing: sanitized.billing } : {}),
  }
  return {
    action: 'save',
    kind,
    target: normalizedTarget,
    contact,
    ...(meta ? { meta } : {}),
    ...(options?.nonce ? { nonce: options.nonce } : {}),
    ...(typeof options?.rev === 'number' && Number.isSafeInteger(options.rev) && options.rev > 0
      ? { rev: options.rev }
      : {}),
    ...(options?.expectedGenTag && GEN_TAG_RE.test(options.expectedGenTag)
      ? { expected_gen_tag: options.expectedGenTag }
      : {}),
  }
}

export async function saveCheckoutDraftWithResult(
  kind: CheckoutDraftKind,
  target: string,
  form: CheckoutDraft,
  stillCurrent: () => boolean,
  options?: SaveCheckoutDraftOptions
): Promise<SaveCheckoutDraftResult> {
  const normalizedTarget = normalizeTarget(kind, target)
  if (!normalizedTarget || hasOpener()) return { saved: false, genChanged: false }
  const storage = getSessionStorage()
  if (!storage || !stillCurrent()) return { saved: false, genChanged: false }
  const sanitized = sanitizeDraft(form)
  if (!hasMeaningfulCheckoutDraft(sanitized)) return { saved: false, genChanged: false }

  const nowMs = Date.now()
  const key = checkoutDraftStorageKey(kind, normalizedTarget)
  abortPendingSave(key)
  const controller = new AbortController()
  scopeAbortControllers.set(key, controller)

  const startEpoch = draftEpoch
  const startSessionSignal = readSessionSignal()
  const seq = (scopeSaveSeq.get(key) ?? 0) + 1
  scopeSaveSeq.set(key, seq)

  const existing = readScopedIndex(storage, key)
  const liveExisting =
    existing &&
    existing.exp > nowMs &&
    (existing.authSignal === undefined || existing.authSignal === startSessionSignal)
      ? existing
      : null
  const nextRev = allocateNextDraftRev(key, liveExisting)
  const expectedGenTag = liveExisting?.genTag ?? scopeGenTag.get(key) ?? undefined

  // P2-2: NEVER raise `minRev` before receiving HTTP 200 (so a 204 overflow never invalidates
  // the last confirmed draft). For Order Note retraction (`includeNote === false`), record only
  // a non-PII `noteOffRev` watermark synchronously so an in-flight reload never re-checks a
  // retracted note while still keeping all previously confirmed contact fields restorable (P1-6).
  if (liveExisting) {
    const nextNoteOffRev =
      sanitized.includeNote === false
        ? nextRev
        : sanitized.includeNote === true
          ? undefined
          : liveExisting.noteOffRev
    if (nextNoteOffRev !== liveExisting.noteOffRev) {
      try {
        storage.setItem(
          key,
          serializeScopedIndex({
            ...liveExisting,
            ...(startSessionSignal !== undefined ? { authSignal: startSessionSignal } : {}),
            ...(nextNoteOffRev !== undefined ? { noteOffRev: nextNoteOffRev } : { noteOffRev: undefined }),
          })
        )
      } catch {
        // Ignore storage errors.
      }
    }
  }

  try {
    let res = await postWithStatus(
      buildSavePayload(kind, normalizedTarget, sanitized, {
        nonce: liveExisting?.nonce,
        rev: nextRev,
        expectedGenTag,
      }),
      2500,
      controller.signal
    )
    if (res?.genChanged) {
      if (scopeAbortControllers.get(key) === controller) {
        scopeAbortControllers.delete(key)
      }
      handleGenChangedSignal(options?.onGenChanged)
      return { saved: false, genChanged: true }
    }
    // If a reused nonce was already revoked server-side, transparently mint a fresh nonce once
    // while keeping expectedGenTag intact so cross-session saves remain blocked.
    if (
      res?.status === 400 &&
      liveExisting?.nonce &&
      stillCurrent() &&
      draftEpoch === startEpoch &&
      readSessionSignal() === startSessionSignal &&
      scopeSaveSeq.get(key) === seq
    ) {
      res = await postWithStatus(
        buildSavePayload(kind, normalizedTarget, sanitized, {
          rev: nextRev,
          expectedGenTag,
        }),
        2500,
        controller.signal
      )
      if (res?.genChanged) {
        if (scopeAbortControllers.get(key) === controller) {
          scopeAbortControllers.delete(key)
        }
        handleGenChangedSignal(options?.onGenChanged)
        return { saved: false, genChanged: true }
      }
    }
    if (scopeAbortControllers.get(key) === controller) {
      scopeAbortControllers.delete(key)
    }
    const body = res?.status === 200 ? (res.body as Record<string, unknown> | null) : null
    if (
      !body ||
      typeof body.nonce !== 'string' ||
      !NONCE_RE.test(body.nonce) ||
      typeof body.exp !== 'number' ||
      !Number.isSafeInteger(body.exp)
    ) {
      return { saved: false, genChanged: false }
    }
    const { nonce, exp } = body
    const confirmedGenTag = extractGenTag(body, res?.genTag ?? null) ?? expectedGenTag
    const invalidated =
      !stillCurrent() ||
      draftEpoch !== startEpoch ||
      readSessionSignal() !== startSessionSignal ||
      exp <= Date.now()
    if (invalidated) {
      // Session switched, logged out, or cleared while save was in-flight:
      // NEVER write the nonce and actively discard the server cookie this late save just wrote.
      await postWithStatus({ action: 'discard', kind, nonce }, 3000)
      return { saved: false, genChanged: false }
    }
    if (scopeSaveSeq.get(key) !== seq) {
      // A newer save for this same scope already superseded us; do not overwrite its nonce.
      return { saved: false, genChanged: false }
    }
    const latestStored = readScopedIndex(storage, key)
    const minRev = Math.max(nextRev, latestStored?.minRev ?? 0)
    const remainingNoteOffRev =
      latestStored?.noteOffRev && latestStored.noteOffRev > nextRev
        ? latestStored.noteOffRev
        : undefined
    if (confirmedGenTag) {
      scopeGenTag.set(key, confirmedGenTag)
    }
    const written = writeScopedNonce(storage, key, {
      nonce,
      exp,
      ...(startSessionSignal !== undefined ? { authSignal: startSessionSignal } : {}),
      minRev,
      ...(confirmedGenTag ? { genTag: confirmedGenTag } : {}),
      ...(remainingNoteOffRev ? { noteOffRev: remainingNoteOffRev } : {}),
    })
    if (!written) {
      await postWithStatus({ action: 'discard', kind, nonce }, 3000)
      return { saved: false, genChanged: false }
    }
    return { saved: true, genChanged: false }
  } catch {
    if (scopeAbortControllers.get(key) === controller) {
      scopeAbortControllers.delete(key)
    }
    return { saved: false, genChanged: false }
  }
}

export async function saveCheckoutDraft(
  kind: CheckoutDraftKind,
  target: string,
  form: CheckoutDraft,
  stillCurrent: () => boolean,
  options?: SaveCheckoutDraftOptions
): Promise<boolean> {
  const result = await saveCheckoutDraftWithResult(kind, target, form, stillCurrent, options)
  return result.saved
}

// Synchronous-index + keepalive save for pagehide / visibilitychange(hidden) when
// real user edits have not yet confirmed HTTP 200. Stores ONLY an opaque 256-bit
// random nonce + non-PII metadata in sessionStorage (zero PII) and sends the
// encrypted payload via keepalive fetch so immediate reloads recover latest edits.
export function saveCheckoutDraftKeepalive(
  kind: CheckoutDraftKind,
  target: string,
  form: CheckoutDraft,
  stillCurrent: () => boolean,
  options?: SaveCheckoutDraftOptions
): boolean {
  const normalizedTarget = normalizeTarget(kind, target)
  if (!normalizedTarget || hasOpener()) return false
  const storage = getSessionStorage()
  if (!storage || !stillCurrent()) return false
  const sanitized = sanitizeDraft(form)
  if (!hasMeaningfulCheckoutDraft(sanitized)) return false

  const nowMs = Date.now()
  pruneCheckoutDraftIndices(storage, nowMs)
  const key = checkoutDraftStorageKey(kind, normalizedTarget)
  const startSessionSignal = readSessionSignal()
  const existing = readScopedIndex(storage, key)
  const liveExisting =
    existing &&
    existing.exp > nowMs &&
    (existing.authSignal === undefined || existing.authSignal === startSessionSignal)
      ? existing
      : null
  const nonce = liveExisting ? liveExisting.nonce : generateCryptoNonce()
  if (!nonce) return false

  const nextRev = allocateNextDraftRev(key, liveExisting)
  const expectedGenTag = liveExisting?.genTag ?? scopeGenTag.get(key) ?? undefined
  // Preserve existing exp and confirmed `minRev` optimistically (NEVER bump minRev pre-200!).
  const optimisticExp = liveExisting ? liveExisting.exp : nowMs + DRAFT_TTL_MS
  const optimisticNoteOffRev =
    sanitized.includeNote === false
      ? nextRev
      : sanitized.includeNote === true
        ? undefined
        : liveExisting?.noteOffRev
  if (
    !writeScopedNonce(
      storage,
      key,
      {
        nonce,
        exp: optimisticExp,
        ...(startSessionSignal !== undefined ? { authSignal: startSessionSignal } : {}),
        ...(liveExisting?.minRev ? { minRev: liveExisting.minRev } : {}),
        ...(expectedGenTag ? { genTag: expectedGenTag } : {}),
        ...(optimisticNoteOffRev ? { noteOffRev: optimisticNoteOffRev } : {}),
        pendingSaveAt: nowMs,
      },
      nowMs
    )
  ) {
    return false
  }

  // Do NOT abort an already-dispatched debounced save on pagehide: if it already reached the
  // server and replaced the prior ciphertext, aborting it in the browser would discard its
  // Set-Cookie while this keepalive save is still in-flight. Server monotonic rev + client
  // scopeSaveSeq guarantee newer edits always win cleanly.
  const startEpoch = draftEpoch
  const seq = (scopeSaveSeq.get(key) ?? 0) + 1
  scopeSaveSeq.set(key, seq)

  void postWithStatus(
    buildSavePayload(kind, normalizedTarget, sanitized, {
      nonce,
      rev: nextRev,
      expectedGenTag,
    }),
    2500
  ).then((res) => {
    if (res?.genChanged) {
      handleGenChangedSignal(options?.onGenChanged)
      return
    }
    const body = res?.status === 200 ? (res.body as Record<string, unknown> | null) : null
    if (
      !body ||
      typeof body.nonce !== 'string' ||
      !NONCE_RE.test(body.nonce) ||
      typeof body.exp !== 'number' ||
      !Number.isSafeInteger(body.exp)
    ) {
      return
    }
    const confirmedGenTag = extractGenTag(body, res?.genTag ?? null) ?? expectedGenTag
    if (
      !stillCurrent() ||
      draftEpoch !== startEpoch ||
      readSessionSignal() !== startSessionSignal ||
      body.exp <= Date.now()
    ) {
      const currentStorage = getSessionStorage()
      if (currentStorage) {
        const stored = readScopedIndex(currentStorage, key)
        if (stored?.nonce === body.nonce) {
          safeRemoveItem(currentStorage, key)
        }
        removeLegacyIfMatchingOrOrphan(currentStorage, new Set([body.nonce]))
      }
      void postWithStatus({ action: 'discard', kind, nonce: body.nonce }, 3000)
      return
    }
    if (scopeSaveSeq.get(key) !== seq) return
    const currentStorage = getSessionStorage()
    if (currentStorage) {
      const latestStored = readScopedIndex(currentStorage, key)
      const remainingNoteOffRev =
        latestStored?.noteOffRev && latestStored.noteOffRev > nextRev
          ? latestStored.noteOffRev
          : undefined
      if (confirmedGenTag) {
        scopeGenTag.set(key, confirmedGenTag)
      }
      writeScopedNonce(currentStorage, key, {
        nonce: body.nonce,
        exp: body.exp,
        ...(startSessionSignal !== undefined ? { authSignal: startSessionSignal } : {}),
        minRev: Math.max(nextRev, latestStored?.minRev ?? 0),
        ...(confirmedGenTag ? { genTag: confirmedGenTag } : {}),
        ...(remainingNoteOffRev ? { noteOffRev: remainingNoteOffRev } : {}),
      })
    }
  })
  return true
}

function parseServerDraftResponse(
  raw: unknown,
  headerGenTag: string | null
): { draft: CheckoutDraft; rev: number; genTag?: string } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const result = raw as Record<string, unknown>
  if (
    typeof result.email !== 'string' ||
    !result.shipping ||
    typeof result.sameAddress !== 'boolean' ||
    (!result.sameAddress && !result.billing)
  ) {
    return null
  }
  const meta =
    result.meta && typeof result.meta === 'object' && !Array.isArray(result.meta)
      ? (result.meta as Record<string, unknown>)
      : undefined
  const parsed = sanitizeDraft({
    email: result.email,
    shipping: sanitizeAddress(result.shipping),
    sameAddress: result.sameAddress,
    ...(!result.sameAddress && result.billing ? { billing: sanitizeAddress(result.billing) } : {}),
    ...(typeof meta?.provider === 'string' ? { provider: meta.provider } : {}),
    ...(typeof meta?.orderNote === 'string' ? { orderNote: meta.orderNote } : {}),
    ...(typeof meta?.includeNote === 'boolean' ? { includeNote: meta.includeNote } : {}),
    ...(typeof meta?.orderNotificationConsent === 'boolean'
      ? { orderNotificationConsent: meta.orderNotificationConsent }
      : {}),
    ...(typeof meta?.saveAddressToAccount === 'boolean'
      ? { saveAddressToAccount: meta.saveAddressToAccount }
      : {}),
    ...(meta?.depositBrief ? { depositBrief: sanitizeDepositBrief(meta.depositBrief) } : {}),
  })
  if (!hasMeaningfulCheckoutDraft(parsed)) return null
  const rev =
    typeof result.rev === 'number' && Number.isSafeInteger(result.rev) && result.rev >= 0
      ? result.rev
      : 0
  const genTag = extractGenTag(result, headerGenTag)
  return { draft: parsed, rev, ...(genTag ? { genTag } : {}) }
}

export async function restoreCheckoutDraft(
  kind: CheckoutDraftKind,
  target: string
): Promise<CheckoutDraft | null> {
  const normalizedTarget = normalizeTarget(kind, target)
  if (!normalizedTarget || hasOpener()) return null
  const storage = getSessionStorage()
  if (!storage) return null

  const nowMs = Date.now()
  const key = checkoutDraftStorageKey(kind, normalizedTarget)
  let index = readScopedIndex(storage, key)
  let legacySource: 'primary' | 'preserved' | null = null

  if (index) {
    if (index.exp <= nowMs) {
      safeRemoveItem(storage, key)
      removeLegacyIfMatchingOrOrphan(storage, new Set([index.nonce]))
      void postWithStatus({ action: 'discard', kind, nonce: index.nonce }, 3000)
      return null
    }
  } else {
    let legacy = readLegacyIndex(storage)
    if (legacy) {
      legacySource = 'primary'
    } else {
      legacy = readPreservedLegacyIndex(storage)
      if (legacy) legacySource = 'preserved'
    }
    if (!legacy) {
      pruneCheckoutDraftIndices(storage, nowMs)
      return null
    }
    // Never borrow another target's scoped nonce (prevents Card B from touching Card A's draft).
    const ownerKey = findScopeOwningNonce(storage, legacy.nonce)
    if (ownerKey && ownerKey !== key) {
      pruneCheckoutDraftIndices(storage, nowMs)
      return null
    }
    if (legacy.exp <= nowMs) {
      safeRemoveItem(storage, legacySource === 'primary' ? LEGACY_INDEX_KEY : PRESERVED_LEGACY_INDEX_KEY)
      void postWithStatus({ action: 'discard', kind, nonce: legacy.nonce }, 3000)
      return null
    }
    index = legacy
  }

  const startEpoch = draftEpoch
  const startSessionSignal = readSessionSignal()
  const startSaveSeq = scopeSaveSeq.get(key) ?? 0

  // P0-1: Verify creation-time auth signal BEFORE reading from server.
  if (index.authSignal !== undefined && startSessionSignal !== index.authSignal) {
    safeRemoveItem(storage, key)
    removeLegacyIfMatchingOrOrphan(storage, new Set([index.nonce]))
    void postWithStatus({ action: 'discard', kind, nonce: index.nonce }, 3000)
    return null
  }

  const readOnce = () =>
    postWithStatus(
      { action: 'read', kind, target: normalizedTarget, nonce: index.nonce },
      3500,
      undefined,
      false
    )

  let res = await readOnce()

  if (res?.genChanged) {
    handleGenChangedSignal()
    return null
  }

  // Re-verify session signal and clear epoch AFTER awaiting network response (P0-1).
  const isStaleReadContext = () => {
    const sig = readSessionSignal()
    return (
      draftEpoch !== startEpoch ||
      sig !== startSessionSignal ||
      (index.authSignal !== undefined && sig !== index.authSignal)
    )
  }

  if (isStaleReadContext()) {
    return null
  }
  if (!res) return null

  // When an unloading tab just dispatched a keepalive save (`pendingSaveAt` within grace window),
  // the reloaded page's initial `read` can race ahead of the browser committing the keepalive
  // response's Set-Cookie header. Retry briefly while keeping all epoch/session/gen guards intact
  // so immediate refresh recovers 100% of form fields instead of wiping the nonce on a transient 204.
  if (
    res.status === 204 &&
    !legacySource &&
    (scopeSaveSeq.get(key) ?? 0) === startSaveSeq &&
    typeof index.pendingSaveAt === 'number' &&
    Date.now() - index.pendingSaveAt >= 0 &&
    Date.now() - index.pendingSaveAt <= KEEPALIVE_GRACE_MS
  ) {
    for (const delayMs of KEEPALIVE_RETRY_DELAYS_MS) {
      await new Promise((resolve) => setTimeout(resolve, delayMs))
      if (
        isStaleReadContext() ||
        (scopeSaveSeq.get(key) ?? 0) !== startSaveSeq ||
        Date.now() >= index.exp
      ) {
        return null
      }
      const retryRes = await readOnce()
      if (retryRes?.genChanged) {
        handleGenChangedSignal()
        return null
      }
      if (isStaleReadContext()) {
        return null
      }
      if (!retryRes) {
        return null
      }
      res = retryRes
      if (res.status !== 204) {
        break
      }
    }
  }

  if (res.status === 204) {
    // P1-1: Never wipe a newer live scoped index if a save occurred while this read was in flight,
    // or if the server signalled X-D4U-Draft-Preserved: 1 (same-nonce replacement / unrelated target).
    if ((scopeSaveSeq.get(key) ?? 0) !== startSaveSeq) {
      return null
    }
    const currentStorage = getSessionStorage()
    if (currentStorage) {
      if (legacySource) {
        if (res.preserved) {
          if (readScopedIndex(currentStorage, key)?.nonce === index.nonce) {
            return null
          }
          // P1-5: Valid cookie belongs to another target owned by this tab's nonce.
          // Preserve the legacy index so returning to Card A still restores its form,
          // without leaving stale target noise on the legacy key.
          try {
            currentStorage.setItem(
              PRESERVED_LEGACY_INDEX_KEY,
              JSON.stringify({ nonce: index.nonce, exp: index.exp })
            )
            if (legacySource === 'primary') {
              const currentLegacy = readLegacyIndex(currentStorage)
              if (currentLegacy?.nonce === index.nonce) {
                safeRemoveItem(currentStorage, LEGACY_INDEX_KEY)
              }
            }
            scheduleNextExpiryCleanup(currentStorage)
          } catch {
            // Ignore storage errors.
          }
        } else {
          if (legacySource === 'primary') {
            const currentLegacy = readLegacyIndex(currentStorage)
            if (currentLegacy?.nonce === index.nonce) {
              safeRemoveItem(currentStorage, LEGACY_INDEX_KEY)
            }
          } else {
            const currentPreserved = readPreservedLegacyIndex(currentStorage)
            if (currentPreserved?.nonce === index.nonce) {
              safeRemoveItem(currentStorage, PRESERVED_LEGACY_INDEX_KEY)
            }
          }
        }
      } else if (!res.preserved) {
        const currentScoped = readScopedIndex(currentStorage, key)
        if (currentScoped?.nonce === index.nonce) {
          safeRemoveItem(currentStorage, key)
        }
        removeLegacyIfMatchingOrOrphan(currentStorage, new Set([index.nonce]))
      }
    }
    return null
  }

  if (res.status !== 200 || Date.now() >= index.exp) return null
  const parsed = parseServerDraftResponse(res.body, res.genTag)
  if (!parsed) return null

  if (index.genTag && parsed.genTag && index.genTag !== parsed.genTag) {
    handleGenChangedSignal()
    return null
  }

  // P0-1: Verify the browser's live HttpOnly generation cookie still matches this delayed read's
  // generation BEFORE delivering fields to UI (blocks pure-HTTP logout with zero JS notification).
  const resolvedGenTag = parsed.genTag ?? index.genTag
  if (resolvedGenTag) {
    const stillSameGen = await verifyCheckoutDraftGeneration(resolvedGenTag)
    const postVerifySignal = readSessionSignal()
    if (
      !stillSameGen ||
      draftEpoch !== startEpoch ||
      postVerifySignal !== startSessionSignal ||
      (index.authSignal !== undefined && postVerifySignal !== index.authSignal)
    ) {
      return null
    }
  }

  // P1-6: Reject stale server snapshots older than the latest HTTP-200-confirmed `minRev`.
  const currentStorageAfter = getSessionStorage()
  const latestIndex =
    currentStorageAfter && !legacySource ? readScopedIndex(currentStorageAfter, key) ?? index : index
  if (typeof latestIndex.minRev === 'number' && latestIndex.minRev > 0 && parsed.rev < latestIndex.minRev) {
    return null
  }
  // P1-6: Respect an unconfirmed Order Note retraction (`noteOffRev > rev`) without throwing away
  // the payer's confirmed contact/shipping details or breaking P2-2 overflow recovery.
  if (typeof latestIndex.noteOffRev === 'number' && latestIndex.noteOffRev > parsed.rev) {
    parsed.draft.includeNote = false
  }
  if (parsed.rev > 0) {
    scopeLastRev.set(key, Math.max(scopeLastRev.get(key) ?? 0, parsed.rev))
  }
  if (resolvedGenTag) {
    scopeGenTag.set(key, resolvedGenTag)
  }

  // Promote orphan legacy index, clear settled pendingSaveAt, or persist newly learned genTag
  // onto the scoped index without extending TTL.
  if (
    currentStorageAfter &&
    draftEpoch === startEpoch &&
    readSessionSignal() === startSessionSignal &&
    (scopeSaveSeq.get(key) ?? 0) === startSaveSeq &&
    (legacySource ||
      latestIndex.pendingSaveAt !== undefined ||
      (resolvedGenTag && latestIndex.genTag !== resolvedGenTag))
  ) {
    try {
      currentStorageAfter.setItem(
        key,
        serializeScopedIndex({
          nonce: latestIndex.nonce,
          exp: latestIndex.exp,
          ...(startSessionSignal !== undefined ? { authSignal: startSessionSignal } : {}),
          ...(parsed.rev > 0
            ? { minRev: Math.max(parsed.rev, latestIndex.minRev ?? 0) }
            : latestIndex.minRev
              ? { minRev: latestIndex.minRev }
              : {}),
          ...(resolvedGenTag ? { genTag: resolvedGenTag } : {}),
          ...(latestIndex.noteOffRev ? { noteOffRev: latestIndex.noteOffRev } : {}),
        })
      )
      if (legacySource) {
        currentStorageAfter.setItem(
          LEGACY_INDEX_KEY,
          JSON.stringify({ nonce: index.nonce, exp: index.exp })
        )
        currentStorageAfter.removeItem(PRESERVED_LEGACY_INDEX_KEY)
      }
      scheduleNextExpiryCleanup(currentStorageAfter)
    } catch {
      // Ignore storage errors.
    }
  }
  return parsed.draft
}

// Preserved export name for backward compatibility.
export async function takeCheckoutDraft(
  kind: CheckoutDraftKind,
  target: string
): Promise<CheckoutDraft | null> {
  return restoreCheckoutDraft(kind, target)
}
