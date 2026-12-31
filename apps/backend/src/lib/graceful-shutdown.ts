export type ShutdownPhase = 'listeners' | 'resources'

export interface ShutdownHookOptions {
  phase?: ShutdownPhase
  timeoutMs?: number
}

export interface SseResponseLike {
  destroyed?: boolean
  writableEnded?: boolean
  end(): unknown
  once?(event: 'close', listener: () => void): unknown
  off?(event: 'close', listener: () => void): unknown
  removeListener?(event: 'close', listener: () => void): unknown
}

export interface HttpResponseLike {
  destroyed?: boolean
  writableEnded?: boolean
  writableFinished?: boolean
  once(event: 'finish' | 'close', listener: () => void): unknown
  off?(event: 'finish' | 'close', listener: () => void): unknown
  removeListener?(event: 'finish' | 'close', listener: () => void): unknown
}

export interface RedisLike {
  status?: string
  quit?: () => Promise<unknown>
  disconnect: (reconnect?: boolean) => void
}

export interface ShutdownHookResult {
  name: string
  phase: ShutdownPhase
  status: 'fulfilled' | 'rejected' | 'timed_out'
  durationMs: number
  error?: string
}

export interface ShutdownSummary {
  signal: string
  closedSseCount: number
  drainedInFlightCount: number
  remainingInFlightCount: number
  drainTimedOut: boolean
  durationMs: number
  results: ShutdownHookResult[]
}

export interface GracefulShutdownOptions {
  drainTimeoutMs?: number
  hookTimeoutMs?: number
  hardTimeoutMs?: number
  exit?: (code: number) => void
  exitOnComplete?: boolean | 'auto'
  logger?: Pick<Console, 'info' | 'warn' | 'error'>
  force?: boolean
}

export const DEFAULT_DRAIN_TIMEOUT_MS = 3000
export const DEFAULT_HOOK_TIMEOUT_MS = 3000
export const DEFAULT_HARD_TIMEOUT_MS = 8000

interface HookEntry {
  name: string
  phase: ShutdownPhase
  timeoutMs?: number
  fn: () => void | Promise<void>
}

interface SseEntry {
  res: SseResponseLike
  cleanup: () => void
  detach?: () => void
}

const hooks = new Map<string, HookEntry>()
const sseConnections = new Map<SseResponseLike, SseEntry>()
const inFlightCleanups = new Map<HttpResponseLike, () => void>()
const drainWaiters = new Set<() => void>()

let shuttingDown = false
let shutdownPromise: Promise<ShutdownSummary> | undefined
let hardDeadlineTimer: NodeJS.Timeout | undefined
let uninstallSignalHandlers: (() => void) | undefined

function removeEventListener(
  target: { off?: (event: any, fn: () => void) => unknown; removeListener?: (event: any, fn: () => void) => unknown },
  event: 'finish' | 'close',
  listener: () => void,
) {
  if (typeof target.off === 'function') target.off(event, listener)
  else if (typeof target.removeListener === 'function') target.removeListener(event, listener)
}

function notifyDrainWaiters() {
  if (inFlightCleanups.size > 0 || !drainWaiters.size) return
  for (const resolve of [...drainWaiters]) resolve()
  drainWaiters.clear()
}

export function isShuttingDown(): boolean {
  return shuttingDown
}

export function activeSseCount(): number {
  return sseConnections.size
}

export function inFlightRequestCount(): number {
  return inFlightCleanups.size
}

export function registerShutdownHook(
  name: string,
  fn: () => void | Promise<void>,
  options: ShutdownHookOptions = {},
): () => void {
  const entry: HookEntry = {
    name,
    fn,
    phase: options.phase ?? 'resources',
    timeoutMs: options.timeoutMs,
  }
  hooks.set(name, entry)
  return () => {
    if (hooks.get(name) === entry) hooks.delete(name)
  }
}

export function trackInFlightRequest(res: HttpResponseLike): () => void {
  if (res.destroyed || res.writableEnded || res.writableFinished) return () => {}
  if (sseConnections.has(res as unknown as SseResponseLike)) return () => {}
  const existing = inFlightCleanups.get(res)
  if (existing) return existing

  let active = true
  const done = () => {
    if (!active) return
    active = false
    inFlightCleanups.delete(res)
    removeEventListener(res, 'finish', done)
    removeEventListener(res, 'close', done)
    notifyDrainWaiters()
  }

  inFlightCleanups.set(res, done)
  res.once('finish', done)
  res.once('close', done)
  return done
}

export function registerSseConnection(res: SseResponseLike, onClose?: () => void): () => void {
  // SSE streams are closed proactively in Phase 1 and must not hold up the
  // in-flight HTTP request drain window for normal short-lived requests.
  const untrackHttp = inFlightCleanups.get(res as unknown as HttpResponseLike)
  untrackHttp?.()

  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    try { onClose?.() } catch {}
  }

  if (shuttingDown || res.destroyed || res.writableEnded) {
    cleanup()
    try {
      if (!res.destroyed && !res.writableEnded) res.end()
    } catch {}
    return () => {}
  }

  const entry: SseEntry = { res, cleanup }
  const unregister = () => {
    if (sseConnections.get(res) !== entry) return
    sseConnections.delete(res)
    entry.detach?.()
  }

  if (typeof res.once === 'function') {
    const onResClose = () => { unregister() }
    res.once('close', onResClose)
    entry.detach = () => removeEventListener(res, 'close', onResClose)
  }

  sseConnections.set(res, entry)
  return unregister
}

function closeAllSseConnections(): number {
  const entries = [...sseConnections.values()]
  sseConnections.clear()
  for (const entry of entries) {
    entry.detach?.()
    entry.cleanup()
    try {
      if (!entry.res.destroyed && !entry.res.writableEnded) entry.res.end()
    } catch {}
  }
  return entries.length
}

async function waitForInFlightRequests(timeoutMs: number): Promise<{ drained: number; remaining: number; timedOut: boolean }> {
  const initial = inFlightCleanups.size
  if (initial === 0) return { drained: 0, remaining: 0, timedOut: false }
  if (timeoutMs <= 0) return { drained: 0, remaining: initial, timedOut: true }

  let timedOut = false
  await new Promise<void>(resolve => {
    let settled = false
    let timer: NodeJS.Timeout | undefined
    const finish = () => {
      if (settled) return
      settled = true
      drainWaiters.delete(finish)
      if (timer) clearTimeout(timer)
      resolve()
    }
    drainWaiters.add(finish)
    timer = setTimeout(() => {
      timedOut = inFlightCleanups.size > 0
      finish()
    }, timeoutMs)
    timer.unref?.()
    if (inFlightCleanups.size === 0) finish()
  })

  const remaining = inFlightCleanups.size
  return { drained: Math.max(0, initial - remaining), remaining, timedOut }
}

async function runHook(entry: HookEntry, defaultTimeoutMs: number, logger: Pick<Console, 'warn'>): Promise<ShutdownHookResult> {
  const started = Date.now()
  const timeoutMs = entry.timeoutMs ?? defaultTimeoutMs
  let timer: NodeJS.Timeout | undefined
  try {
    const work = Promise.resolve().then(() => entry.fn())
    if (timeoutMs > 0) {
      let didTimeout = false
      await Promise.race([
        work,
        new Promise<void>(resolve => {
          timer = setTimeout(() => {
            didTimeout = true
            resolve()
          }, timeoutMs)
          timer.unref?.()
        }),
      ])
      if (didTimeout) {
        // Suppress late unhandled rejections after a hook times out.
        void work.catch(() => {})
        const durationMs = Date.now() - started
        logger.warn(`[graceful-shutdown] Hook "${entry.name}" timed out after ${durationMs}ms`)
        return { name: entry.name, phase: entry.phase, status: 'timed_out', durationMs }
      }
    } else {
      await work
    }
    return { name: entry.name, phase: entry.phase, status: 'fulfilled', durationMs: Date.now() - started }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const durationMs = Date.now() - started
    logger.warn(`[graceful-shutdown] Hook "${entry.name}" failed after ${durationMs}ms: ${message}`)
    return { name: entry.name, phase: entry.phase, status: 'rejected', durationMs, error: message }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function runPhase(phase: ShutdownPhase, defaultTimeoutMs: number, logger: Pick<Console, 'warn'>): Promise<ShutdownHookResult[]> {
  const targets = [...hooks.values()].filter(entry => entry.phase === phase)
  if (!targets.length) return []
  return Promise.all(targets.map(entry => runHook(entry, defaultTimeoutMs, logger)))
}

export async function closeRedisClient(client: RedisLike | undefined, quitTimeoutMs = 1000): Promise<void> {
  if (!client) return
  if (client.status === 'ready' && typeof client.quit === 'function') {
    let timer: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        client.quit(),
        new Promise<void>(resolve => {
          timer = setTimeout(resolve, quitTimeoutMs)
          timer.unref?.()
        }),
      ])
    } catch {
      // Fall back to immediate socket teardown below.
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  try {
    client.disconnect(false)
  } catch {}
}

export function triggerGracefulShutdown(
  signal = 'SIGTERM',
  options: GracefulShutdownOptions = {},
): Promise<ShutdownSummary> {
  if (shutdownPromise) return shutdownPromise

  shuttingDown = true
  const started = Date.now()
  const drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS
  const hookTimeoutMs = options.hookTimeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS
  const hardTimeoutMs = options.hardTimeoutMs ?? DEFAULT_HARD_TIMEOUT_MS
  const logger = options.logger ?? console
  const exit = options.exit ?? ((code: number) => process.exit(code))
  const shouldExitOnComplete = options.exitOnComplete === true

  let exited = false
  const exitOnce = (code: number) => {
    if (exited) return
    exited = true
    if (hardDeadlineTimer) {
      clearTimeout(hardDeadlineTimer)
      hardDeadlineTimer = undefined
    }
    exit(code)
  }

  if (hardTimeoutMs > 0) {
    hardDeadlineTimer = setTimeout(() => {
      hardDeadlineTimer = undefined
      logger.warn(`[graceful-shutdown] Hard shutdown deadline (${hardTimeoutMs}ms) reached for ${signal}; forcing exit`)
      exitOnce(0)
    }, hardTimeoutMs)
    hardDeadlineTimer.unref?.()
  }

  shutdownPromise = (async () => {
    // Phase 1: Close active SSE streams immediately so HTTP server shutdown
    // (including Medusa's GracefulShutdownServer) is never blocked on SSE sockets,
    // then tear down listener-only connections such as PG LISTEN.
    const closedSseCount = closeAllSseConnections()
    const listenerResults = await runPhase('listeners', hookTimeoutMs, logger)

    // Phase 2: Allow in-flight normal HTTP / payment requests a short bounded
    // window to complete their database writes before pools are closed.
    const drain = await waitForInFlightRequests(drainTimeoutMs)

    // Phase 3: Concurrently close registered DB pools, Redis clients, and SMTP pools.
    const resourceResults = await runPhase('resources', hookTimeoutMs, logger)

    const summary: ShutdownSummary = {
      signal,
      closedSseCount,
      drainedInFlightCount: drain.drained,
      remainingInFlightCount: drain.remaining,
      drainTimedOut: drain.timedOut,
      durationMs: Date.now() - started,
      results: [...listenerResults, ...resourceResults],
    }

    if (shouldExitOnComplete) exitOnce(0)
    return summary
  })()

  return shutdownPromise
}

export function installGracefulShutdown(options: GracefulShutdownOptions = {}): () => void {
  if (!options.force && (process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT)) {
    return () => {}
  }
  if (uninstallSignalHandlers) return uninstallSignalHandlers

  const onSignal = (signal: NodeJS.Signals) => {
    const otherHandlers = process.listeners(signal).some(listener => listener !== onSignal)
    const exitOnComplete =
      options.exitOnComplete === undefined || options.exitOnComplete === 'auto'
        ? !otherHandlers
        : options.exitOnComplete
    void triggerGracefulShutdown(signal, { ...options, exitOnComplete })
  }

  process.on('SIGTERM', onSignal)
  process.on('SIGINT', onSignal)

  const uninstall = () => {
    process.off('SIGTERM', onSignal)
    process.off('SIGINT', onSignal)
    if (uninstallSignalHandlers === uninstall) uninstallSignalHandlers = undefined
  }
  uninstallSignalHandlers = uninstall
  return uninstall
}

export function resetGracefulShutdownForTests(): void {
  uninstallSignalHandlers?.()
  uninstallSignalHandlers = undefined
  if (hardDeadlineTimer) {
    clearTimeout(hardDeadlineTimer)
    hardDeadlineTimer = undefined
  }
  for (const entry of sseConnections.values()) entry.detach?.()
  sseConnections.clear()
  for (const done of [...inFlightCleanups.values()]) done()
  inFlightCleanups.clear()
  drainWaiters.clear()
  hooks.clear()
  shuttingDown = false
  shutdownPromise = undefined
}
