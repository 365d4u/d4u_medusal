import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { appendFile, open, readdir, stat, unlink } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { connect as createTlsConnection } from 'node:tls'
import { isUnifiedInvoiceToken } from '../../../../packages/contracts/src/invoice-token.ts'
import {
  MAX_UPSTREAM_PROXY_RESPONSE_BYTES,
  parseCookieHeader,
  readBoundedJson,
  readJsonObjectBody,
  resolveBffUpstreamConfig,
  validateMutationRequest,
  type BffRuntimeOptions,
} from './bff-auth.ts'
import {
  readSignedCartCookie,
  resolveCookieSigningSecret,
} from './cart-checkout-bff.ts'
import {
  CART_DRAFT_COOKIE,
  DRAFT_COOKIE,
  DRAFT_GEN_COOKIE,
  DRAFT_TTL_SECONDS,
  cartDraftCookie,
  createRotatedDraftGenCookie,
  decryptDraftEnvelope,
  deriveDraftAesKey,
  draftCookie,
  draftCookieForKind,
  draftCookieNameForKind,
  encryptDraftEnvelope,
  isValidDraftGenId,
  readDraftGenCookieValue,
} from './checkout-draft-cookie.ts'
import {
  ADDRESS_FIELD_ORDER,
  codePointLength,
  type CheckoutAddressShape,
} from './checkout-validation.ts'
import {
  ALLOWED_DRAFT_PROVIDERS,
  DRAFT_DEPOSIT_BRIEF_LIMITS,
  DRAFT_ORDER_NOTE_MAX_CODE_POINTS,
  type CheckoutDraft,
  type CheckoutDraftKind,
  type CheckoutDraftMeta,
  type DepositBriefDraft,
} from './checkout-draft.ts'
import { matchesMaskedEmail } from './deposit-checkout-policy.ts'

const TTL = DRAFT_TTL_SECONDS * 1000
const BUCKET_MS = TTL
const MAX_COOKIE_BYTES = 3800
const MAX_IN_MEMORY_MAP_SIZE = 200_000
const FULL_SWEEP_INTERVAL_MS = 60_000
const DEGRADED_WARN_INTERVAL_MS = 60_000
const REDIS_SYNC_TIMEOUT_MS = 150
const NONCE_RE = /^[A-Za-z0-9_-]{43}$/
const GEN_TAG_RE = /^[0-9a-f]{16}$/
const CONTROL_OR_ANGLE_RE = /[\u0000-\u001f\u007f<>]/
const NOTE_FORBIDDEN_RE = /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
const LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/

const ADDRESS_LIMITS = {
  first_name: 200,
  last_name: 200,
  address_1: 500,
  address_2: 250,
  city: 500,
  province: 200,
  postal_code: 200,
  country_code: 10,
  phone: 200,
} as const
const DEPOSIT_BRIEF_KEYS = [
  'metal_preference',
  'size_note',
  'preferred_contact',
  'notes',
] as const
const ALLOWED_META_KEYS = new Set<string>([
  'provider',
  'orderNote',
  'includeNote',
  'depositBrief',
])
const ALLOWED_SAVE_BODY_KEYS = new Set<string>([
  'action',
  'kind',
  'target',
  'contact',
  'meta',
  'nonce',
  'rev',
  'expected_gen_tag',
])
const ALLOWED_CLEAR_BODY_KEYS = new Set<string>([
  'action',
  'kind',
  'target',
  'nonce',
])
const ALLOWED_READ_BODY_KEYS = new Set<string>([
  'action',
  'kind',
  'target',
  'nonce',
])
const ALLOWED_VERIFY_GEN_BODY_KEYS = new Set<string>([
  'action',
  'expected_gen_tag',
])
const ALLOWED_KINDS = new Set<string>(['card', 'invoice', 'deposit', 'cart'])

const digest = (value: string) => createHash('sha256').update(value).digest()
const digestHex = (value: string) => digest(value).toString('hex')
const equal = (a: unknown, b: unknown) =>
  timingSafeEqual(digest(JSON.stringify(a)), digest(JSON.stringify(b)))

const keyedHash = (secret: string, prefix: string, value: string) =>
  createHmac('sha256', secret).update(prefix + value).digest('hex')

// Non-sensitive generation tag: sha256(currentRequestGen).slice(0, 16) (zero PII, zero secret).
function computeGenTag(gen: string): string {
  return digestHex(gen).slice(0, 16)
}

function validGenTag(value: unknown): value is string {
  return typeof value === 'string' && GEN_TAG_RE.test(value)
}

// In-process tracking + lock-free 15-minute bucketed async O_APPEND revocation log
// + optional REDIS_URL sync. Contains ZERO PII: only keyed HMAC hashes, rev numbers,
// and expiration timestamps.
const grants = new Map<string, number>()
const clearedCiphertexts = new Map<string, number>()
const replacedCiphertexts = new Map<string, number>()
const revokedNonces = new Map<string, number>()
const highestAcceptedRevs = new Map<string, { rev: number; exp: number }>()
const journalCursors = new Map<string, { ino: number; offset: number }>()
const lastCleanupBucketByScope = new Map<string, number>()
const lastFullSweepByMap = new WeakMap<Map<unknown, unknown>, number>()
const lastDegradedWarnAt = new Map<string, number>()
const grantId = (value: string) => digestHex(value)

type RevocationJournalEntry =
  | { tag: 'c' | 'r' | 'n'; id: string; exp: number }
  | { tag: 'v'; id: string; rev: number; exp: number }

function warnRevocationDegraded(reason: string) {
  const nowMs = Date.now()
  const prev = lastDegradedWarnAt.get(reason) ?? 0
  if (nowMs - prev < DEGRADED_WARN_INTERVAL_MS) return
  lastDegradedWarnAt.set(reason, nowMs)
  console.warn(
    `[checkout-draft] shared revocation sync degraded (${reason}); using in-process revocation and generation cookie`
  )
}

function sweepMap(map: Map<string, number>, nowMs: number) {
  const lastFull = lastFullSweepByMap.get(map as Map<unknown, unknown>) ?? 0
  const doFull = nowMs - lastFull >= FULL_SWEEP_INTERVAL_MS || map.size >= MAX_IN_MEMORY_MAP_SIZE
  if (doFull) {
    lastFullSweepByMap.set(map as Map<unknown, unknown>, nowMs)
    for (const [id, deadline] of map) {
      if (deadline <= nowMs) map.delete(id)
    }
    if (map.size > MAX_IN_MEMORY_MAP_SIZE) {
      let overflow = map.size - MAX_IN_MEMORY_MAP_SIZE
      for (const id of map.keys()) {
        map.delete(id)
        if (--overflow <= 0) break
      }
    }
    return
  }
  for (const [id, deadline] of map) {
    if (deadline > nowMs) break
    map.delete(id)
  }
}

function sweepRevMap(map: Map<string, { rev: number; exp: number }>, nowMs: number) {
  const lastFull = lastFullSweepByMap.get(map as Map<unknown, unknown>) ?? 0
  const doFull = nowMs - lastFull >= FULL_SWEEP_INTERVAL_MS || map.size >= MAX_IN_MEMORY_MAP_SIZE
  if (doFull) {
    lastFullSweepByMap.set(map as Map<unknown, unknown>, nowMs)
    for (const [id, entry] of map) {
      if (entry.exp <= nowMs) map.delete(id)
    }
    if (map.size > MAX_IN_MEMORY_MAP_SIZE) {
      let overflow = map.size - MAX_IN_MEMORY_MAP_SIZE
      for (const id of map.keys()) {
        map.delete(id)
        if (--overflow <= 0) break
      }
    }
    return
  }
  for (const [id, entry] of map) {
    if (entry.exp > nowMs) break
    map.delete(id)
  }
}

function issueGrant(value: string, exp: number, nowMs: number) {
  sweepMap(grants, nowMs)
  grants.set(grantId(value), exp)
}

function isAllowedControlledRevocationDir(candidate: string): boolean {
  const allowedRoots = [
    resolve(tmpdir()),
    '/tmp',
    '/private/tmp',
    '/var/tmp',
    '/private/var/tmp',
    '/run',
    '/var/run',
  ]
  return allowedRoots.some((root) => candidate === root || candidate.startsWith(root + sep))
}

function resolveRevocationDir(
  env?: Record<string, string | undefined>
): string | null {
  const runtimeEnv = env ?? process.env
  const configured = runtimeEnv.CHECKOUT_DRAFT_REVOCATION_DIR?.trim()
  if (!configured) {
    return resolve(tmpdir())
  }
  const resolved = resolve(configured)
  if (!isAllowedControlledRevocationDir(resolved)) {
    warnRevocationDegraded('disallowed_revocation_dir')
    return null
  }
  return resolved
}

function revocationKeyHash(secret: string): string {
  return createHmac('sha256', secret)
    .update('d4u.checkout-draft-rev-journal.v2')
    .digest('hex')
    .slice(0, 24)
}

function bucketNumberFor(nowMs: number): number {
  return Math.floor(nowMs / BUCKET_MS)
}

function getBucketPath(dir: string, keyHash: string, bucket: number): string {
  return join(dir, `d4u-draft-rev-${keyHash}-b${bucket}.log`)
}

function recordHighestAcceptedRevInMemory(
  scopeHash: string,
  rev: number,
  exp: number,
  nowMs: number
) {
  if (!Number.isSafeInteger(rev) || rev < 0 || !Number.isFinite(exp) || exp <= nowMs) return
  sweepRevMap(highestAcceptedRevs, nowMs)
  const existing = highestAcceptedRevs.get(scopeHash)
  if (existing && existing.exp > nowMs) {
    highestAcceptedRevs.set(scopeHash, {
      rev: Math.max(existing.rev, rev),
      exp: Math.max(existing.exp, exp),
    })
  } else {
    highestAcceptedRevs.set(scopeHash, { rev, exp })
  }
}

function getHighestAcceptedRev(scopeHash: string, nowMs: number): number {
  const entry = highestAcceptedRevs.get(scopeHash)
  if (!entry) return 0
  if (entry.exp <= nowMs) {
    highestAcceptedRevs.delete(scopeHash)
    return 0
  }
  return entry.rev
}

function ingestJournalLines(chunk: string, nowMs: number) {
  for (const line of chunk.split('\n')) {
    if (!line) continue
    const parts = line.split(',')
    if (parts.length === 3) {
      const [tag, id, expStr] = parts
      const exp = Number(expStr)
      if (!id || !Number.isFinite(exp) || exp <= nowMs) continue
      if (tag === 'c') {
        sweepMap(clearedCiphertexts, nowMs)
        clearedCiphertexts.set(id, exp)
      } else if (tag === 'r') {
        sweepMap(replacedCiphertexts, nowMs)
        replacedCiphertexts.set(id, exp)
      } else if (tag === 'n') {
        sweepMap(revokedNonces, nowMs)
        revokedNonces.set(id, exp)
      }
    } else if (parts.length === 4 && parts[0] === 'v') {
      const [, id, revStr, expStr] = parts
      const rev = Number(revStr)
      const exp = Number(expStr)
      if (!id || !Number.isSafeInteger(rev) || rev < 0 || !Number.isFinite(exp) || exp <= nowMs) {
        continue
      }
      recordHighestAcceptedRevInMemory(id, rev, exp, nowMs)
    }
  }
}

async function cleanupOldBuckets(dir: string, keyHash: string, minKeepBucket: number) {
  try {
    const prefix = `d4u-draft-rev-${keyHash}-b`
    const entries = await readdir(dir)
    for (const name of entries) {
      if (!name.startsWith(prefix) || !name.endsWith('.log')) continue
      const bucketStr = name.slice(prefix.length, -4)
      if (!/^\d+$/.test(bucketStr)) continue
      const bucket = Number(bucketStr)
      if (bucket < minKeepBucket) {
        const fullPath = join(dir, name)
        journalCursors.delete(fullPath)
        await unlink(fullPath).catch(() => {})
      }
    }
  } catch {
    // Best-effort bounded disk cleanup; never affects request execution.
  }
}

function maybeScheduleBucketCleanup(dir: string, keyHash: string, currentBucket: number) {
  const scopeKey = `${dir}|${keyHash}`
  if (lastCleanupBucketByScope.get(scopeKey) === currentBucket) return
  lastCleanupBucketByScope.set(scopeKey, currentBucket)
  void cleanupOldBuckets(dir, keyHash, currentBucket - 1)
}

async function readBucketIncremental(filePath: string, nowMs: number): Promise<void> {
  let st
  try {
    st = await stat(filePath)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code
    if (code !== 'ENOENT') {
      warnRevocationDegraded('disk_read_failed')
    }
    return
  }
  if (st.size === 0) return
  const cursor = journalCursors.get(filePath)
  let offset = cursor && cursor.ino === st.ino && st.size >= cursor.offset ? cursor.offset : 0
  if (offset >= st.size) return
  const toRead = st.size - offset
  let fh
  try {
    fh = await open(filePath, 'r')
    const buf = Buffer.allocUnsafe(toRead)
    let totalRead = 0
    while (totalRead < toRead) {
      const { bytesRead } = await fh.read(buf, totalRead, toRead - totalRead, offset + totalRead)
      if (bytesRead <= 0) break
      totalRead += bytesRead
    }
    if (totalRead <= 0) return
    const text = buf.subarray(0, totalRead).toString('utf8')
    const lastNewline = text.lastIndexOf('\n')
    if (lastNewline < 0) return
    const completeText = text.slice(0, lastNewline + 1)
    offset += Buffer.byteLength(completeText, 'utf8')
    const latestCursor = journalCursors.get(filePath)
    if (!latestCursor || latestCursor.ino !== st.ino || offset > latestCursor.offset) {
      journalCursors.set(filePath, { ino: st.ino, offset })
    }
    ingestJournalLines(completeText, nowMs)
  } catch {
    warnRevocationDegraded('disk_read_failed')
  } finally {
    if (fh) {
      await fh.close().catch(() => {})
    }
  }
}

async function syncJournalFromDisk(
  secret: string,
  nowMs: number,
  env?: Record<string, string | undefined>
): Promise<void> {
  const dir = resolveRevocationDir(env)
  if (!dir) return
  const keyHash = revocationKeyHash(secret)
  const currentBucket = bucketNumberFor(nowMs)
  maybeScheduleBucketCleanup(dir, keyHash, currentBucket)
  await Promise.all([
    readBucketIncremental(getBucketPath(dir, keyHash, currentBucket - 1), nowMs),
    readBucketIncremental(getBucketPath(dir, keyHash, currentBucket), nowMs),
  ])
}

async function appendJournalEntries(
  secret: string,
  entries: RevocationJournalEntry[],
  nowMs: number,
  env?: Record<string, string | undefined>
): Promise<void> {
  if (entries.length === 0) return
  const dir = resolveRevocationDir(env)
  if (!dir) return
  const keyHash = revocationKeyHash(secret)
  const currentBucket = bucketNumberFor(nowMs)
  const bucketPath = getBucketPath(dir, keyHash, currentBucket)
  const payload =
    entries
      .map((entry) =>
        entry.tag === 'v'
          ? `v,${entry.id},${entry.rev},${Math.floor(entry.exp)}`
          : `${entry.tag},${entry.id},${Math.floor(entry.exp)}`
      )
      .join('\n') + '\n'
  try {
    // Lock-free POSIX atomic O_APPEND (~85-260 bytes << 4096-byte PIPE_BUF):
    // zero read-modify-write, zero rename overwrites, zero lost records under concurrent writers.
    await appendFile(bucketPath, payload, { mode: 0o600 })
    maybeScheduleBucketCleanup(dir, keyHash, currentBucket)
  } catch {
    warnRevocationDegraded('disk_append_failed')
  }
}

function encodeRespCommand(args: string[]): string {
  let out = `*${args.length}\r\n`
  for (const arg of args) {
    out += `$${Buffer.byteLength(arg, 'utf8')}\r\n${arg}\r\n`
  }
  return out
}

function parseRespReply(buf: string): { done: boolean; error?: boolean; values?: Array<string | null> } {
  if (!buf) return { done: false }
  const first = buf[0]
  if (first === '-') {
    const end = buf.indexOf('\r\n')
    return end >= 0 ? { done: true, error: true } : { done: false }
  }
  if (first === '+' || first === ':') {
    const end = buf.indexOf('\r\n')
    return end >= 0 ? { done: true } : { done: false }
  }
  if (first === '*') {
    const headerEnd = buf.indexOf('\r\n')
    if (headerEnd < 0) return { done: false }
    const count = Number(buf.slice(1, headerEnd))
    if (!Number.isInteger(count) || count < 0) return { done: true, values: [] }
    let pos = headerEnd + 2
    const values: Array<string | null> = []
    for (let i = 0; i < count; i++) {
      if (pos >= buf.length || buf[pos] !== '$') return { done: false }
      const lenEnd = buf.indexOf('\r\n', pos)
      if (lenEnd < 0) return { done: false }
      const len = Number(buf.slice(pos + 1, lenEnd))
      pos = lenEnd + 2
      if (len === -1) {
        values.push(null)
        continue
      }
      if (pos + len + 2 > buf.length) return { done: false }
      values.push(buf.slice(pos, pos + len))
      pos += len + 2
    }
    return { done: true, values }
  }
  return { done: true }
}

async function runRedisCommand(
  redisUrl: string,
  commands: string[][]
): Promise<Array<string | null> | null> {
  let parsed: URL
  let host: string
  let port: number
  let password: string
  let username: string
  let dbIndex: number
  try {
    parsed = new URL(redisUrl)
    if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') return null
    host = parsed.hostname || '127.0.0.1'
    port = parsed.port ? Number(parsed.port) : 6379
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
    password = parsed.password ? decodeURIComponent(parsed.password) : ''
    username = parsed.username ? decodeURIComponent(parsed.username) : ''
    const dbMatch = parsed.pathname.match(/^\/(\d+)$/)
    dbIndex = dbMatch ? Number(dbMatch[1]) : 0
  } catch {
    warnRevocationDegraded('redis_url_invalid')
    return null
  }

  const allCommands: string[][] = []
  if (password) {
    allCommands.push(username ? ['AUTH', username, password] : ['AUTH', password])
  }
  if (dbIndex > 0) {
    allCommands.push(['SELECT', String(dbIndex)])
  }
  allCommands.push(...commands)

  return new Promise((resolvePromise) => {
    let settled = false
    const finish = (val: Array<string | null> | null, degradedReason?: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (degradedReason) warnRevocationDegraded(degradedReason)
      try {
        socket.destroy()
      } catch {
        // Ignore destroy errors.
      }
      resolvePromise(val)
    }

    const socket =
      parsed.protocol === 'rediss:'
        ? createTlsConnection({ host, port, servername: host })
        : createConnection({ host, port })

    const timer = setTimeout(() => finish(null, 'redis_timeout'), REDIS_SYNC_TIMEOUT_MS)
    if (typeof timer.unref === 'function') timer.unref()

    let received = ''
    let expectedResponses = allCommands.length
    let lastValues: Array<string | null> | null = null

    socket.on('error', () => finish(null, 'redis_unavailable'))
    socket.on('connect', () => {
      try {
        socket.write(allCommands.map(encodeRespCommand).join(''))
      } catch {
        finish(null, 'redis_write_failed')
      }
    })
    socket.on('data', (chunk: Buffer) => {
      received += chunk.toString('utf8')
      while (expectedResponses > 0 && received.length > 0) {
        const res = parseRespReply(received)
        if (!res.done) break
        if (res.error) {
          finish(null, 'redis_error_reply')
          return
        }
        if (res.values) lastValues = res.values
        if (received[0] === '+' || received[0] === '-' || received[0] === ':') {
          received = received.slice(received.indexOf('\r\n') + 2)
        } else if (received[0] === '*') {
          const headerEnd = received.indexOf('\r\n')
          const count = Number(received.slice(1, headerEnd))
          let pos = headerEnd + 2
          for (let i = 0; i < count; i++) {
            const lenEnd = received.indexOf('\r\n', pos)
            const len = Number(received.slice(pos + 1, lenEnd))
            pos = lenEnd + 2 + (len === -1 ? 0 : len + 2)
          }
          received = received.slice(pos)
        } else {
          received = ''
        }
        expectedResponses -= 1
      }
      if (expectedResponses === 0) finish(lastValues)
    })
  })
}

async function syncRedisRevocationState(
  ctId: string | null,
  ncId: string | null,
  revScopeId: string | null,
  nowMs: number,
  env?: Record<string, string | undefined>
): Promise<void> {
  const redisUrl = (env ?? process.env).REDIS_URL?.trim()
  if (!redisUrl) return
  const keys: string[] = []
  const meta: Array<{ tag: 'c' | 'r' | 'n' | 'v'; id: string }> = []
  if (ctId) {
    keys.push(`d4u:draft-rev:c:${ctId}`, `d4u:draft-rev:r:${ctId}`)
    meta.push({ tag: 'c', id: ctId }, { tag: 'r', id: ctId })
  }
  if (ncId) {
    keys.push(`d4u:draft-rev:n:${ncId}`)
    meta.push({ tag: 'n', id: ncId })
  }
  if (revScopeId) {
    keys.push(`d4u:draft-rev:v:${revScopeId}`)
    meta.push({ tag: 'v', id: revScopeId })
  }
  if (keys.length === 0) return
  const values = await runRedisCommand(redisUrl, [['MGET', ...keys]])
  if (!values) return
  for (let i = 0; i < meta.length; i++) {
    const raw = values[i]
    if (!raw) continue
    const { tag, id } = meta[i]
    if (tag === 'v') {
      const [revStr, expStr] = raw.split(':')
      const rev = Number(revStr)
      const exp = Number(expStr)
      const effectiveExp = Number.isFinite(exp) && exp > nowMs ? exp : nowMs + TTL
      if (Number.isSafeInteger(rev) && rev >= 0) {
        recordHighestAcceptedRevInMemory(id, rev, effectiveExp, nowMs)
      }
      continue
    }
    const exp = Number(raw)
    const effectiveExp = Number.isFinite(exp) && exp > nowMs ? exp : nowMs + TTL
    if (tag === 'c') clearedCiphertexts.set(id, effectiveExp)
    else if (tag === 'r') replacedCiphertexts.set(id, effectiveExp)
    else revokedNonces.set(id, effectiveExp)
  }
}

async function publishRedisRevocations(
  entries: RevocationJournalEntry[],
  nowMs: number,
  env?: Record<string, string | undefined>
): Promise<void> {
  const redisUrl = (env ?? process.env).REDIS_URL?.trim()
  if (!redisUrl || entries.length === 0) return
  const commands = entries.map((entry) => [
    'SET',
    `d4u:draft-rev:${entry.tag}:${entry.id}`,
    entry.tag === 'v' ? `${entry.rev}:${Math.floor(entry.exp)}` : String(Math.floor(entry.exp)),
    'PX',
    String(Math.max(1000, Math.ceil(entry.exp - nowMs))),
  ])
  await runRedisCommand(redisUrl, commands)
}

async function persistRevocations(
  secret: string,
  entries: RevocationJournalEntry[],
  nowMs: number,
  env?: Record<string, string | undefined>
): Promise<void> {
  if (entries.length === 0) return
  await Promise.all([
    appendJournalEntries(secret, entries, nowMs, env),
    publishRedisRevocations(entries, nowMs, env),
  ])
}

function markClearedCiphertext(
  rawCookie: string,
  secret: string,
  exp: number,
  nowMs: number
): RevocationJournalEntry {
  const id = keyedHash(secret, 'ct:', rawCookie)
  const effectiveExp = Math.max(exp, nowMs + 1000)
  sweepMap(clearedCiphertexts, nowMs)
  clearedCiphertexts.set(id, effectiveExp)
  return { tag: 'c', id, exp: effectiveExp }
}

function markReplacedCiphertext(
  rawCookie: string,
  secret: string,
  exp: number,
  nowMs: number
): RevocationJournalEntry {
  const id = keyedHash(secret, 'ct:', rawCookie)
  const effectiveExp = Math.max(exp, nowMs + 1000)
  sweepMap(replacedCiphertexts, nowMs)
  replacedCiphertexts.set(id, effectiveExp)
  return { tag: 'r', id, exp: effectiveExp }
}

function markRevokedNonce(
  nonce: string,
  secret: string,
  exp: number,
  nowMs: number
): RevocationJournalEntry {
  const id = keyedHash(secret, 'nc:', nonce)
  const effectiveExp = Math.max(exp, nowMs + 1000)
  sweepMap(revokedNonces, nowMs)
  revokedNonces.set(id, effectiveExp)
  return { tag: 'n', id, exp: effectiveExp }
}

function markAcceptedRev(
  scopeHash: string,
  rev: number,
  exp: number,
  nowMs: number
): RevocationJournalEntry {
  const effectiveExp = Math.max(exp, nowMs + 1000)
  recordHighestAcceptedRevInMemory(scopeHash, rev, effectiveExp, nowMs)
  return { tag: 'v', id: scopeHash, rev, exp: effectiveExp }
}

function lookupMap(map: Map<string, number>, id: string, nowMs: number): boolean {
  const deadline = map.get(id)
  if (!deadline) return false
  if (deadline <= nowMs) {
    map.delete(id)
    return false
  }
  return true
}

function isClearedCiphertext(rawCookie: string, secret: string, nowMs: number): boolean {
  return lookupMap(clearedCiphertexts, keyedHash(secret, 'ct:', rawCookie), nowMs)
}

function isReplacedCiphertext(rawCookie: string, secret: string, nowMs: number): boolean {
  return lookupMap(replacedCiphertexts, keyedHash(secret, 'ct:', rawCookie), nowMs)
}

function isRevokedNonce(nonce: string, secret: string, nowMs: number): boolean {
  return lookupMap(revokedNonces, keyedHash(secret, 'nc:', nonce), nowMs)
}

function reply(
  body: unknown = null,
  options: {
    cookies?: string[]
    status?: number
    extraHeaders?: Record<string, string>
  } = {}
) {
  const status = options.status ?? 200
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...(options.extraHeaders ?? {}),
  })
  for (const cookieHeader of options.cookies ?? []) {
    headers.append('Set-Cookie', cookieHeader)
  }
  return body === null && status === 200
    ? new Response(null, { status: 204, headers })
    : Response.json(body, { status, headers })
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function address(value: unknown): value is CheckoutAddressShape {
  return (
    record(value) &&
    Object.keys(value).length === ADDRESS_FIELD_ORDER.length &&
    ADDRESS_FIELD_ORDER.every(
      (key) =>
        typeof value[key] === 'string' &&
        value[key].length <= ADDRESS_LIMITS[key] &&
        !CONTROL_OR_ANGLE_RE.test(value[key])
    )
  )
}

function validContact(value: unknown): value is CheckoutDraft {
  return (
    record(value) &&
    typeof value.email === 'string' &&
    value.email.length <= 254 &&
    !CONTROL_OR_ANGLE_RE.test(value.email) &&
    address(value.shipping) &&
    typeof value.sameAddress === 'boolean' &&
    (value.sameAddress ? !('billing' in value) : address(value.billing)) &&
    Object.keys(value).length === (value.sameAddress ? 3 : 4)
  )
}

function validDepositBrief(value: unknown): value is DepositBriefDraft {
  if (!record(value)) return false
  const keys = Object.keys(value)
  if (keys.length !== DEPOSIT_BRIEF_KEYS.length) return false
  return DEPOSIT_BRIEF_KEYS.every((key) => {
    const entry = value[key]
    return (
      typeof entry === 'string' &&
      codePointLength(entry) <= DRAFT_DEPOSIT_BRIEF_LIMITS[key] &&
      !NOTE_FORBIDDEN_RE.test(entry)
    )
  })
}

function validMeta(value: unknown): value is CheckoutDraftMeta {
  if (!record(value)) return false
  const keys = Object.keys(value)
  if (keys.length === 0 || keys.some((key) => !ALLOWED_META_KEYS.has(key))) return false
  if ('provider' in value) {
    if (typeof value.provider !== 'string' || !ALLOWED_DRAFT_PROVIDERS.has(value.provider)) {
      return false
    }
  }
  if ('orderNote' in value) {
    if (
      typeof value.orderNote !== 'string' ||
      codePointLength(value.orderNote) > DRAFT_ORDER_NOTE_MAX_CODE_POINTS ||
      NOTE_FORBIDDEN_RE.test(value.orderNote)
    ) {
      return false
    }
  }
  if ('includeNote' in value && typeof value.includeNote !== 'boolean') {
    return false
  }
  if ('depositBrief' in value && !validDepositBrief(value.depositBrief)) {
    return false
  }
  return true
}

function validKind(kind: unknown): kind is CheckoutDraftKind {
  return typeof kind === 'string' && ALLOWED_KINDS.has(kind)
}

function validTarget(kind: unknown, target: unknown): target is string {
  if (typeof target !== 'string') return false
  if (kind === 'invoice') return isUnifiedInvoiceToken(target)
  if (kind === 'card') return /^[A-Za-z0-9_-]{12,128}$/.test(target)
  if (kind === 'deposit') {
    return /^[A-Za-z0-9._-]{1,180}$/.test(target) && target !== '.' && target !== '..'
  }
  if (kind === 'cart') return /^[A-Za-z0-9_-]{8,128}$/.test(target)
  return false
}

function validNonce(nonce: unknown): nonce is string {
  return typeof nonce === 'string' && NONCE_RE.test(nonce)
}

function validRev(rev: unknown): rev is number {
  return typeof rev === 'number' && Number.isSafeInteger(rev) && rev >= 0
}

// An anonymous status read only. Do not forward browser credentials, call
// payment/complete, or allow a client-supplied status to unlock a draft.
async function checkPayable(
  kind: CheckoutDraftKind,
  target: string,
  draftEmail: string,
  options: BffRuntimeOptions,
  request: Request,
  secret: string,
  now: () => number
): Promise<'payable' | 'terminal' | 'error'> {
  if (kind === 'cart') {
    // Strictly require a valid signed cart cookie whose cart_id matches target (P1-1).
    const parsedCart = readSignedCartCookie(request, secret, now())
    if (!parsedCart.present || !parsedCart.payload || parsedCart.payload.cart_id !== target) {
      return 'terminal'
    }
    return 'payable'
  }

  const upstream = resolveBffUpstreamConfig(options.env)
  if (!upstream.ok) return 'error'
  const { backendUrl, publishableKey } = upstream.config
  const signal = AbortSignal.timeout(2500)
  const path =
    kind === 'invoice'
      ? '/store/invoices/by-token/'
      : kind === 'deposit'
        ? '/store/catalog/products/'
        : '/store/payment-cards/'
  try {
    const response = await (options.fetchImpl ?? fetch)(
      backendUrl + path + encodeURIComponent(target),
      {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal,
        headers: { 'x-publishable-api-key': publishableKey, Accept: 'application/json' },
      }
    )
    if (response.status === 404) return 'terminal'
    if (!response.ok) return 'error'
    const data = await readBoundedJson(response, MAX_UPSTREAM_PROXY_RESPONSE_BYTES, { signal })
    if (!record(data)) return 'error'
    if (kind === 'deposit') {
      if (!record(data.product) || typeof data.product.id !== 'string' || !data.product.id.trim()) {
        return 'error'
      }
      if (
        record(data.product.custom_pricing) &&
        data.product.custom_pricing.self_serve_deposit_enabled === false
      ) {
        return 'terminal'
      }
      return 'payable'
    }
    if (kind === 'invoice') {
      if (!record(data.invoice)) return 'error'
      return (data.invoice.status === 'unpaid' || data.invoice.status === 'failed') &&
        !data.invoice.receipt_payment
        ? 'payable'
        : 'terminal'
    }
    if (typeof data.effective_status !== 'string' || typeof data.status !== 'string') {
      return 'error'
    }
    // P1-3: Enforce requires_matching_email at the network boundary so mismatched
    // drafts return 204 + Max-Age=0 with zero fields crossing the wire.
    if (data.requires_matching_email === true) {
      const maskedEmail =
        typeof data.masked_customer_email === 'string' ? data.masked_customer_email : null
      if (!draftEmail.trim() || !matchesMaskedEmail(draftEmail, maskedEmail)) {
        return 'terminal'
      }
    }
    // Use live post-fetch clock so cards expiring mid-request are rejected immediately (P1-2).
    const checkedAt = now()
    return data.effective_status === 'open' &&
      data.status === 'open' &&
      !data.receipt &&
      (data.expires_at === null ||
        (typeof data.expires_at === 'string' && Date.parse(data.expires_at) > checkedAt))
      ? 'payable'
      : 'terminal'
  } catch {
    return 'error'
  }
}

interface DecryptedDraftPayload {
  kind: CheckoutDraftKind
  target: string
  nonce: string
  exp: number
  gen: string
  rev?: number
  contact: CheckoutDraft
  meta?: CheckoutDraftMeta
}

function decryptDraftCookie(
  encoded: string,
  key: Buffer,
  aad: Buffer
): DecryptedDraftPayload | null {
  const parsed = decryptDraftEnvelope(encoded, key, aad)
  if (
    !parsed ||
    !validKind(parsed.kind) ||
    !validTarget(parsed.kind, parsed.target) ||
    !validNonce(parsed.nonce) ||
    typeof parsed.exp !== 'number' ||
    !Number.isSafeInteger(parsed.exp) ||
    !isValidDraftGenId(parsed.gen) ||
    (parsed.rev !== undefined && !validRev(parsed.rev))
  ) {
    return null
  }
  return parsed as unknown as DecryptedDraftPayload
}

function normalizeHostForProtocol(rawHost: string, protocol: string): string | null {
  const trimmed = rawHost.trim().toLowerCase()
  if (!trimmed || /[\s,/@\\]/.test(trimmed)) return null
  try {
    const parsed = new URL(`${protocol}//${trimmed}`)
    if (
      parsed.pathname !== '/' ||
      parsed.search ||
      parsed.hash ||
      parsed.username ||
      parsed.password
    ) {
      return null
    }
    return parsed.host.toLowerCase()
  } catch {
    return null
  }
}

function hasExactTrustedHost(
  request: Request,
  originUrl: URL,
  env?: Record<string, string | undefined>
): boolean {
  const rawHost = request.headers.get('host')?.trim() || ''
  if (rawHost && /[\s,/@\\]/.test(rawHost)) {
    return false
  }
  let requestUrlHost: string
  try {
    requestUrlHost = new URL(request.url).host
  } catch {
    return false
  }
  const host = (rawHost || requestUrlHost).toLowerCase()
  const normalizedHost = normalizeHostForProtocol(host, originUrl.protocol)
  if (!normalizedHost) {
    return false
  }
  const rawForwardedHost = request.headers.get('x-forwarded-host')
  const runtimeEnv = env ?? process.env
  const hasCanonicalOriginEnv = Boolean(
    runtimeEnv.APP_ORIGIN?.trim() || runtimeEnv.NEXT_PUBLIC_SITE_URL?.trim()
  )
  const hostMatchesOrLoopback =
    normalizedHost === originUrl.host || (hasCanonicalOriginEnv && LOOPBACK_HOST_RE.test(host))

  // Tighten proxy trust boundary (P2-4):
  // - Reject any X-Forwarded-Host containing an ambiguous/disagreeing host (e.g. `www.365d4u.com, evil.test`).
  // - Normalize explicit default ports (`:443` for https, `:80` for http) and accept identical multi-hop
  //   canonical proxy entries (e.g. CDN + Nginx both appending `www.365d4u.com`).
  // - Allow loopback reverse-proxy Host (127.0.0.1/localhost/[::1]) when canonical APP_ORIGIN /
  //   NEXT_PUBLIC_SITE_URL was already strictly validated by validateMutationRequest.
  if (rawForwardedHost !== null) {
    const hops = rawForwardedHost.split(',').map((h) => h.trim())
    if (hops.length === 0 || hops.some((h) => !h)) {
      return false
    }
    for (const hop of hops) {
      const normalizedHop = normalizeHostForProtocol(hop, originUrl.protocol)
      if (!normalizedHop || normalizedHop !== originUrl.host) {
        return false
      }
    }
    return hostMatchesOrLoopback
  }

  return hostMatchesOrLoopback
}

export async function handleCheckoutDraft(request: Request, options: BffRuntimeOptions = {}) {
  const origin = request.headers.get('origin')
  const site = request.headers.get('sec-fetch-site')
  if (
    request.method !== 'POST' ||
    !origin ||
    (site && site !== 'same-origin') ||
    validateMutationRequest(request, { env: options.env })
  ) {
    return reply(null, { status: 403 })
  }
  let originUrl: URL
  try {
    originUrl = new URL(origin)
  } catch {
    return reply(null, { status: 403 })
  }
  if (originUrl.origin !== origin || !hasExactTrustedHost(request, originUrl, options.env)) {
    return reply(null, { status: 403 })
  }

  const now = options.nowMs ?? Date.now
  const parsed = await readJsonObjectBody(request)
  if (!parsed.ok) return reply(null, { status: 400 })
  const { action, kind, target, nonce, contact, meta, rev, expected_gen_tag } = parsed.body
  const requestCookies = parseCookieHeader(request.headers.get('cookie'))
  const cardOrInvoiceCookie = requestCookies[DRAFT_COOKIE]
  const cartCookie = requestCookies[CART_DRAFT_COOKIE]
  const rawGenCookie = requestCookies[DRAFT_GEN_COOKIE]
  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) {
    const clearCookies: string[] = []
    if (cardOrInvoiceCookie) clearCookies.push(draftCookie(''))
    if (cartCookie) clearCookies.push(cartDraftCookie(''))
    return clearCookies.length ? reply(null, { cookies: clearCookies }) : reply()
  }
  const key = deriveDraftAesKey(secret)
  const aadFor = (cookieName: string) => Buffer.from(cookieName + '|' + origin)
  const genCheck = readDraftGenCookieValue(rawGenCookie, secret)

  // Lightweight generation check for pure-HTTP logout detection without JS notification (P0-1 / P0-2).
  if (action === 'verify_gen') {
    const bodyKeys = Object.keys(parsed.body)
    if (
      bodyKeys.length !== 2 ||
      bodyKeys.some((k) => !ALLOWED_VERIFY_GEN_BODY_KEYS.has(k)) ||
      !validGenTag(expected_gen_tag)
    ) {
      return reply(null, { status: 400 })
    }
    if (genCheck.status === 'invalid') {
      return reply(null, {
        cookies: [draftCookie(''), cartDraftCookie('')],
        extraHeaders: { 'X-D4U-Draft-Gen-Changed': '1' },
      })
    }
    const currentGenTag = computeGenTag(genCheck.gen)
    if (!equal(expected_gen_tag, currentGenTag)) {
      return reply(null, {
        cookies: [draftCookie(''), cartDraftCookie('')],
        extraHeaders: { 'X-D4U-Draft-Gen-Changed': '1' },
      })
    }
    return reply(
      { ok: true, gen_tag: currentGenTag },
      { extraHeaders: { 'X-D4U-Draft-Gen-Tag': currentGenTag } }
    )
  }

  if (action === 'save') {
    const bodyKeys = Object.keys(parsed.body)
    const hasMeta = 'meta' in parsed.body && meta !== undefined
    const hasNonce = 'nonce' in parsed.body && nonce !== undefined
    const hasRev = 'rev' in parsed.body && rev !== undefined
    const hasExpectedGenTag = 'expected_gen_tag' in parsed.body && expected_gen_tag !== undefined
    const nowMs = now()
    if (
      bodyKeys.some((k) => !ALLOWED_SAVE_BODY_KEYS.has(k)) ||
      !validKind(kind) ||
      !validTarget(kind, target) ||
      !validContact(contact) ||
      (hasMeta && !validMeta(meta)) ||
      (hasNonce && !validNonce(nonce)) ||
      (hasRev && !validRev(rev)) ||
      (hasExpectedGenTag && !validGenTag(expected_gen_tag))
    ) {
      return reply(null, { status: 400 })
    }
    // P0-1: save NEVER writes/overwrites __Secure-d4u_draft_gen_v1; reject tampered gen cookies.
    if (genCheck.status === 'invalid') {
      return hasExpectedGenTag
        ? reply(null, {
            cookies: [draftCookie(''), cartDraftCookie('')],
            extraHeaders: { 'X-D4U-Draft-Gen-Changed': '1' },
          })
        : reply()
    }
    const currentGen = genCheck.gen
    const currentGenTag = computeGenTag(currentGen)

    // P0-1 / P0-2: Refuse to save stale form state into a newer generation rotated by
    // pure-HTTP logout/login in another tab (even with zero JS notification).
    if (hasExpectedGenTag && !equal(expected_gen_tag, currentGenTag)) {
      return reply(null, {
        cookies: [draftCookie(''), cartDraftCookie('')],
        extraHeaders: { 'X-D4U-Draft-Gen-Changed': '1' },
      })
    }

    const targetCookieName = draftCookieNameForKind(kind)
    const previous = requestCookies[targetCookieName]
    const aad = aadFor(targetCookieName)

    const revScopeHash =
      hasNonce && hasRev
        ? keyedHash(secret, 'rv:', `${currentGen}:${kind}:${target}:${nonce as string}`)
        : null

    if (hasNonce || revScopeHash) {
      await syncJournalFromDisk(secret, nowMs, options.env)
      await syncRedisRevocationState(
        null,
        hasNonce ? keyedHash(secret, 'nc:', nonce as string) : null,
        revScopeHash,
        nowMs,
        options.env
      )
      if (hasNonce && isRevokedNonce(nonce as string, secret, nowMs)) {
        return reply(null, { status: 400 })
      }
      // P1-6: Server-side monotonic rev watermark rejects out-of-order lower rev
      // even when two concurrent requests carry the same old Cookie.
      if (revScopeHash) {
        const highestRev = getHighestAcceptedRev(revScopeHash, nowMs)
        if ((rev as number) < highestRev) {
          return reply(null, { extraHeaders: { 'X-D4U-Draft-Preserved': '1' } })
        }
      }
    }

    if (kind === 'cart') {
      const parsedCart = readSignedCartCookie(request, secret, nowMs)
      if (!parsedCart.present || !parsedCart.payload || parsedCart.payload.cart_id !== target) {
        return reply()
      }
    }

    const prevSaved = previous ? decryptDraftCookie(previous, key, aad) : null
    // P1-6: Never let a slower out-of-order save with an older client `rev` clobber a newer save
    // from the same tab/nonce (a fresh tab has a new nonce starting at rev=1 and must be allowed to save).
    if (
      prevSaved &&
      equal(prevSaved.gen, currentGen) &&
      prevSaved.exp > nowMs &&
      equal([kind, target], [prevSaved.kind, prevSaved.target]) &&
      hasNonce &&
      equal(prevSaved.nonce, nonce) &&
      hasRev &&
      prevSaved.rev !== undefined &&
      (rev as number) < prevSaved.rev
    ) {
      return reply(null, { extraHeaders: { 'X-D4U-Draft-Preserved': '1' } })
    }

    // P2-1: Preserve existing exp when the draft content has not changed (re-clicking Pay without editing).
    const contentUnchanged = Boolean(
      prevSaved &&
        equal(prevSaved.gen, currentGen) &&
        prevSaved.exp > nowMs &&
        equal([kind, target], [prevSaved.kind, prevSaved.target]) &&
        equal(contact, prevSaved.contact) &&
        equal(hasMeta ? meta : null, prevSaved.meta ?? null)
    )
    const effectiveExp = contentUnchanged && prevSaved ? prevSaved.exp : nowMs + TTL
    const cookieMaxAge = contentUnchanged
      ? Math.max(1, Math.ceil((effectiveExp - nowMs) / 1000))
      : DRAFT_TTL_SECONDS
    const effectiveNonce = hasNonce ? (nonce as string) : randomBytes(32).toString('base64url')
    const effectiveRev = hasRev ? (rev as number) : contentUnchanged ? prevSaved?.rev : undefined
    const index = { nonce: effectiveNonce, exp: effectiveExp }
    const value = encryptDraftEnvelope(
      {
        kind,
        target,
        ...index,
        gen: currentGen,
        ...(effectiveRev !== undefined ? { rev: effectiveRev } : {}),
        contact,
        ...(hasMeta ? { meta } : {}),
      },
      key,
      aad
    )

    // P2-2: Check size limit BEFORE revoking any existing valid draft cookie or advancing rev;
    // never destroy old draft on overflow.
    if (value.length > MAX_COOKIE_BYTES) {
      return reply()
    }

    const revEntries: RevocationJournalEntry[] = []
    if (previous) {
      const prevId = grantId(previous)
      grants.delete(prevId)
      const prevExp = prevSaved && prevSaved.exp > nowMs ? prevSaved.exp : nowMs + TTL
      revEntries.push(markReplacedCiphertext(previous, secret, prevExp, nowMs))
      if (prevSaved && !equal(prevSaved.nonce, effectiveNonce)) {
        revEntries.push(markRevokedNonce(prevSaved.nonce, secret, prevExp, nowMs))
      }
    }
    if (effectiveRev !== undefined) {
      const effectiveRevScopeHash = keyedHash(
        secret,
        'rv:',
        `${currentGen}:${kind}:${target}:${effectiveNonce}`
      )
      revEntries.push(markAcceptedRev(effectiveRevScopeHash, effectiveRev, effectiveExp, nowMs))
    }
    if (revEntries.length > 0) {
      await persistRevocations(secret, revEntries, nowMs, options.env)
    }

    issueGrant(value, index.exp, nowMs)
    const includeGenTagInBody = hasRev || hasNonce || hasExpectedGenTag || hasMeta
    return reply(
      includeGenTagInBody ? { ...index, gen_tag: currentGenTag } : index,
      {
        cookies: [draftCookieForKind(kind, value, cookieMaxAge)],
        extraHeaders: { 'X-D4U-Draft-Gen-Tag': currentGenTag },
      }
    )
  }

  if (action === 'clear') {
    const bodyKeys = Object.keys(parsed.body)
    if (bodyKeys.some((k) => !ALLOWED_CLEAR_BODY_KEYS.has(k))) {
      return reply(null, { status: 400 })
    }
    // Reject ambiguous target without kind (P2-3).
    if (target !== undefined && kind === undefined) {
      return reply(null, { status: 400 })
    }
    if (kind !== undefined && !validKind(kind)) {
      return reply(null, { status: 400 })
    }
    if (target !== undefined && !validTarget(kind, target)) {
      return reply(null, { status: 400 })
    }
    if (nonce !== undefined && !validNonce(nonce)) {
      return reply(null, { status: 400 })
    }

    const isGlobalClear = kind === undefined && target === undefined
    const nowMs = now()
    if (isGlobalClear) {
      // P0-1 / P0-2: Global clear expires BOTH draft cookies and rotates __Secure-d4u_draft_gen_v1
      // even when no draft cookie is present yet, so any delayed in-flight save is rejected.
      const rotatedGen = createRotatedDraftGenCookie(secret)
      const revEntries: RevocationJournalEntry[] = []
      for (const [cookieName, rawCookie] of [
        [DRAFT_COOKIE, cardOrInvoiceCookie],
        [CART_DRAFT_COOKIE, cartCookie],
      ] as const) {
        if (!rawCookie) continue
        const id = grantId(rawCookie)
        grants.delete(id)
        const saved = decryptDraftCookie(rawCookie, key, aadFor(cookieName))
        const exp = saved && saved.exp > nowMs ? saved.exp : nowMs + TTL
        revEntries.push(markClearedCiphertext(rawCookie, secret, exp, nowMs))
        if (saved) {
          revEntries.push(markRevokedNonce(saved.nonce, secret, exp, nowMs))
        }
      }
      if (revEntries.length > 0) {
        await persistRevocations(secret, revEntries, nowMs, options.env)
      }
      return reply(null, { cookies: [draftCookie(''), cartDraftCookie(''), rotatedGen] })
    }

    // P2-3: Scoped clear ONLY inspects and expires the dedicated cookie for `kind`
    // (`__Secure-d4u_cart_draft_v1` for cart, `__Secure-d4u_checkout_draft_v1` for card/invoice/deposit).
    const targetCookieName = draftCookieNameForKind(kind as CheckoutDraftKind)
    const previous = requestCookies[targetCookieName]
    const clearCookieHeader = draftCookieForKind(kind as CheckoutDraftKind, '')
    const aad = aadFor(targetCookieName)

    if (!previous) return reply(null, { cookies: [clearCookieHeader] })
    const id = grantId(previous)
    const saved = decryptDraftCookie(previous, key, aad)
    if (!saved) {
      grants.delete(id)
      const revEntry = markClearedCiphertext(previous, secret, nowMs + TTL, nowMs)
      await persistRevocations(secret, [revEntry], nowMs, options.env)
      return reply(null, { cookies: [clearCookieHeader] })
    }
    if (target !== undefined) {
      if (!equal([kind, target], [saved.kind, saved.target])) return reply()
    } else if (!equal(kind, saved.kind)) {
      return reply()
    }
    const exp = saved.exp > nowMs ? saved.exp : nowMs + TTL
    grants.delete(id)
    const revEntries = [
      markClearedCiphertext(previous, secret, exp, nowMs),
      markRevokedNonce(saved.nonce, secret, exp, nowMs),
    ]
    await persistRevocations(secret, revEntries, nowMs, options.env)
    return reply(null, { cookies: [clearCookieHeader] })
  }

  if (action === 'read') {
    const bodyKeys = Object.keys(parsed.body)
    if (
      bodyKeys.length !== 4 ||
      bodyKeys.some((k) => !ALLOWED_READ_BODY_KEYS.has(k)) ||
      !validKind(kind) ||
      !validTarget(kind, target) ||
      !validNonce(nonce)
    ) {
      return reply()
    }
    const targetCookieName = draftCookieNameForKind(kind)
    const previous = requestCookies[targetCookieName]
    const clearCookieHeader = draftCookieForKind(kind, '')
    const aad = aadFor(targetCookieName)
    if (!previous) {
      return reply()
    }
    const nowMs = now()
    const id = grantId(previous)
    if (genCheck.status === 'invalid') {
      grants.delete(id)
      const revEntry = markClearedCiphertext(previous, secret, nowMs + TTL, nowMs)
      await persistRevocations(secret, [revEntry], nowMs, options.env)
      return reply(null, { cookies: [clearCookieHeader] })
    }
    const currentGen = genCheck.gen
    const currentGenTag = computeGenTag(currentGen)

    await syncJournalFromDisk(secret, nowMs, options.env)
    await syncRedisRevocationState(
      keyedHash(secret, 'ct:', previous),
      keyedHash(secret, 'nc:', nonce),
      null,
      nowMs,
      options.env
    )
    // P1-1: Replaced ciphertext (including same-nonce keepalive save) returns 204 WITHOUT
    // revoking the shared live nonce and WITHOUT sending Max-Age=0 over the newer cookie.
    // Signal X-D4U-Draft-Preserved: 1 when the same nonce is still alive so late reads never wipe the index.
    if (isReplacedCiphertext(previous, secret, nowMs)) {
      grants.delete(id)
      const sameNonceStillLive = !isRevokedNonce(nonce, secret, nowMs)
      return sameNonceStillLive
        ? reply(null, { extraHeaders: { 'X-D4U-Draft-Preserved': '1' } })
        : reply()
    }
    if (isClearedCiphertext(previous, secret, nowMs)) {
      grants.delete(id)
      return reply(null, { cookies: [clearCookieHeader] })
    }
    const saved = decryptDraftCookie(previous, key, aad)
    if (!saved) {
      grants.delete(id)
      const revEntry = markClearedCiphertext(previous, secret, nowMs + TTL, nowMs)
      await persistRevocations(secret, [revEntry], nowMs, options.env)
      return reply(null, { cookies: [clearCookieHeader] })
    }
    // P0-1 / P0-2: Generation mismatch proves a logout/login/global-clear happened after this
    // draft cookie was minted. Reject immediately and expire the stale zombie cookie.
    if (!equal(saved.gen, currentGen)) {
      grants.delete(id)
      const exp = Math.max(saved.exp, nowMs + TTL)
      const revEntries = [
        markClearedCiphertext(previous, secret, exp, nowMs),
        markRevokedNonce(saved.nonce, secret, exp, nowMs),
      ]
      await persistRevocations(secret, revEntries, nowMs, options.env)
      return reply(null, {
        cookies: [clearCookieHeader],
        extraHeaders: { 'X-D4U-Draft-Gen-Changed': '1' },
      })
    }
    if (!equal(saved.nonce, nonce)) {
      // Mismatched nonce (different tab or guessed request): never leak and never destroy owner's cookie.
      return reply()
    }
    if (!equal([kind, target], [saved.kind, saved.target])) {
      // Unrelated target owned by this tab's nonce: never leak, never expire another target's cookie,
      // and signal legacy index preservation (P1-5).
      return reply(null, { extraHeaders: { 'X-D4U-Draft-Preserved': '1' } })
    }
    if (
      saved.exp <= nowMs ||
      isRevokedNonce(saved.nonce, secret, nowMs) ||
      !validContact(saved.contact) ||
      (saved.meta !== undefined && !validMeta(saved.meta))
    ) {
      grants.delete(id)
      const exp = Math.max(saved.exp, nowMs + TTL)
      const revEntries = [
        markClearedCiphertext(previous, secret, exp, nowMs),
        markRevokedNonce(saved.nonce, secret, exp, nowMs),
      ]
      await persistRevocations(secret, revEntries, nowMs, options.env)
      return reply(null, { cookies: [clearCookieHeader] })
    }

    const payableState = await checkPayable(
      kind,
      target,
      saved.contact.email,
      options,
      request,
      secret,
      now
    )
    const afterNow = now()
    await syncJournalFromDisk(secret, afterNow, options.env)
    await syncRedisRevocationState(
      keyedHash(secret, 'ct:', previous),
      keyedHash(secret, 'nc:', saved.nonce),
      null,
      afterNow,
      options.env
    )

    // P1-1: If replaced mid-flight (same-nonce keepalive or newer save), reject stale read
    // WITHOUT revoking the shared live nonce and WITHOUT sending Max-Age=0 over the newer cookie.
    if (isReplacedCiphertext(previous, secret, afterNow)) {
      grants.delete(id)
      const sameNonceStillLive = !isRevokedNonce(saved.nonce, secret, afterNow)
      return sameNonceStillLive
        ? reply(null, { extraHeaders: { 'X-D4U-Draft-Preserved': '1' } })
        : reply()
    }

    // Fail-closed unified rejection & expiry on terminal states, requires_matching_email mismatch,
    // upstream 500/timeout/malformed JSON, mid-flight expiration, or concurrent clear/revocation (P1-1, P1-2, P1-3).
    if (
      payableState !== 'payable' ||
      saved.exp <= afterNow ||
      isClearedCiphertext(previous, secret, afterNow) ||
      isRevokedNonce(saved.nonce, secret, afterNow)
    ) {
      grants.delete(id)
      const exp = Math.max(saved.exp, afterNow + TTL)
      const revEntries = [
        markClearedCiphertext(previous, secret, exp, afterNow),
        markRevokedNonce(saved.nonce, secret, exp, afterNow),
      ]
      await persistRevocations(secret, revEntries, afterNow, options.env)
      return reply(null, { cookies: [clearCookieHeader] })
    }

    return reply(
      {
        ...saved.contact,
        ...(saved.meta ? { meta: saved.meta } : {}),
        ...(saved.rev !== undefined ? { rev: saved.rev } : {}),
        gen_tag: currentGenTag,
      },
      { extraHeaders: { 'X-D4U-Draft-Gen-Tag': currentGenTag } }
    )
  }

  if ((action !== 'restore' && action !== 'discard') || !validNonce(nonce)) {
    return reply()
  }

  const nowMs = now()

  if (action === 'discard') {
    const candidates: Array<{ cookieName: string; raw: string; clearHeader: string }> = []
    if (validKind(kind)) {
      const name = draftCookieNameForKind(kind)
      const raw = requestCookies[name]
      if (raw) {
        candidates.push({ cookieName: name, raw, clearHeader: draftCookieForKind(kind, '') })
      }
    } else {
      if (cardOrInvoiceCookie) {
        candidates.push({ cookieName: DRAFT_COOKIE, raw: cardOrInvoiceCookie, clearHeader: draftCookie('') })
      }
      if (cartCookie) {
        candidates.push({ cookieName: CART_DRAFT_COOKIE, raw: cartCookie, clearHeader: cartDraftCookie('') })
      }
    }
    if (candidates.length === 0) return reply()

    const revEntries: RevocationJournalEntry[] = []
    const clearCookies: string[] = []
    for (const entry of candidates) {
      const id = grantId(entry.raw)
      if (genCheck.status === 'invalid') {
        grants.delete(id)
        revEntries.push(markClearedCiphertext(entry.raw, secret, nowMs + TTL, nowMs))
        clearCookies.push(entry.clearHeader)
        continue
      }
      const saved = decryptDraftCookie(entry.raw, key, aadFor(entry.cookieName))
      if (!saved) {
        grants.delete(id)
        revEntries.push(markClearedCiphertext(entry.raw, secret, nowMs + TTL, nowMs))
        clearCookies.push(entry.clearHeader)
        continue
      }
      if (!equal(saved.gen, genCheck.gen)) {
        grants.delete(id)
        const exp = Math.max(saved.exp, nowMs + TTL)
        revEntries.push(
          markClearedCiphertext(entry.raw, secret, exp, nowMs),
          markRevokedNonce(saved.nonce, secret, exp, nowMs)
        )
        clearCookies.push(entry.clearHeader)
        continue
      }
      // A different tab must not be able to discard the latest tab's cookie.
      if (!equal(saved.nonce, nonce)) continue
      const exp = saved.exp > nowMs ? saved.exp : nowMs + TTL
      grants.delete(id)
      revEntries.push(
        markClearedCiphertext(entry.raw, secret, exp, nowMs),
        markRevokedNonce(saved.nonce, secret, exp, nowMs)
      )
      clearCookies.push(entry.clearHeader)
    }
    if (revEntries.length > 0) {
      await persistRevocations(secret, revEntries, nowMs, options.env)
    }
    return clearCookies.length ? reply(null, { cookies: clearCookies }) : reply()
  }

  // Backward-compatible single-consume `action: 'restore'`.
  const targetCookieName = validKind(kind) ? draftCookieNameForKind(kind) : DRAFT_COOKIE
  const previous = requestCookies[targetCookieName]
  const clearCookieHeader = validKind(kind) ? draftCookieForKind(kind, '') : draftCookie('')
  const aad = aadFor(targetCookieName)
  if (!previous) {
    return reply()
  }
  const id = grantId(previous)
  if (genCheck.status === 'invalid') {
    grants.delete(id)
    const revEntry = markClearedCiphertext(previous, secret, nowMs + TTL, nowMs)
    await persistRevocations(secret, [revEntry], nowMs, options.env)
    return reply(null, { cookies: [clearCookieHeader] })
  }
  const currentGen = genCheck.gen
  const currentGenTag = computeGenTag(currentGen)
  await syncJournalFromDisk(secret, nowMs, options.env)
  await syncRedisRevocationState(
    keyedHash(secret, 'ct:', previous),
    keyedHash(secret, 'nc:', nonce),
    null,
    nowMs,
    options.env
  )
  if (isReplacedCiphertext(previous, secret, nowMs)) {
    grants.delete(id)
    const sameNonceStillLive = !isRevokedNonce(nonce, secret, nowMs)
    return sameNonceStillLive
      ? reply(null, { extraHeaders: { 'X-D4U-Draft-Preserved': '1' } })
      : reply()
  }
  const deadline = grants.get(id)
  if (!deadline || deadline <= nowMs || isClearedCiphertext(previous, secret, nowMs)) {
    grants.delete(id)
    return reply(null, { cookies: [clearCookieHeader] })
  }
  const saved = decryptDraftCookie(previous, key, aad)
  if (!saved) {
    grants.delete(id)
    return reply(null, { cookies: [clearCookieHeader] })
  }
  if (!equal(saved.gen, currentGen)) {
    grants.delete(id)
    const exp = Math.max(saved.exp, nowMs + TTL)
    const revEntries = [
      markClearedCiphertext(previous, secret, exp, nowMs),
      markRevokedNonce(saved.nonce, secret, exp, nowMs),
    ]
    await persistRevocations(secret, revEntries, nowMs, options.env)
    return reply(null, { cookies: [clearCookieHeader] })
  }
  // A different tab must not be able to consume the latest tab's cookie.
  if (!equal(saved.nonce, nonce)) return reply()
  if (
    !grants.delete(id) ||
    !validKind(kind) ||
    !validTarget(kind, target) ||
    !equal([kind, target, nonce, deadline], [saved.kind, saved.target, saved.nonce, saved.exp]) ||
    !validContact(saved.contact) ||
    (saved.meta !== undefined && !validMeta(saved.meta)) ||
    isRevokedNonce(saved.nonce, secret, nowMs)
  ) {
    const revEntries = [
      markClearedCiphertext(previous, secret, deadline, nowMs),
      markRevokedNonce(saved.nonce, secret, deadline, nowMs),
    ]
    await persistRevocations(secret, revEntries, nowMs, options.env)
    return reply(null, { cookies: [clearCookieHeader] })
  }

  const payableState = await checkPayable(
    kind,
    target,
    saved.contact.email,
    options,
    request,
    secret,
    now
  )
  const afterNow = now()
  await syncJournalFromDisk(secret, afterNow, options.env)
  await syncRedisRevocationState(
    keyedHash(secret, 'ct:', previous),
    keyedHash(secret, 'nc:', saved.nonce),
    null,
    afterNow,
    options.env
  )

  if (isReplacedCiphertext(previous, secret, afterNow)) {
    const sameNonceStillLive = !isRevokedNonce(saved.nonce, secret, afterNow)
    return sameNonceStillLive
      ? reply(null, { extraHeaders: { 'X-D4U-Draft-Preserved': '1' } })
      : reply()
  }
  if (
    payableState !== 'payable' ||
    deadline <= afterNow ||
    isClearedCiphertext(previous, secret, afterNow) ||
    isRevokedNonce(saved.nonce, secret, afterNow)
  ) {
    const revEntries = [
      markClearedCiphertext(previous, secret, deadline, afterNow),
      markRevokedNonce(saved.nonce, secret, deadline, afterNow),
    ]
    await persistRevocations(secret, revEntries, afterNow, options.env)
    return reply(null, { cookies: [clearCookieHeader] })
  }
  const revEntries = [
    markClearedCiphertext(previous, secret, deadline, afterNow),
    markRevokedNonce(saved.nonce, secret, deadline, afterNow),
  ]
  await persistRevocations(secret, revEntries, afterNow, options.env)
  return reply(
    saved.meta ? { ...saved.contact, meta: saved.meta } : saved.contact,
    {
      cookies: [clearCookieHeader],
      extraHeaders: { 'X-D4U-Draft-Gen-Tag': currentGenTag },
    }
  )
}
