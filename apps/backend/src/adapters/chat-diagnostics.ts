import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'
import { AccountError } from '../modules/customer-account/errors'

type Step = 'input' | 'verify_account' | 'configuration' | 'local_owner' | 'flow_lookup' | 'flow_response'
  | 'archive_check' | 'threads' | 'select_thread' | 'cursor' | 'messages' | 'format_messages' | 'recheck_account'
  | 'media_ticket' | 'media_lookup' | 'media_origin' | 'media_stream'
type Phase = 'connect' | 'begin' | 'query' | 'rollback'
type Trace = {
  id: string
  attempt: number
  operation: 'list' | 'thread' | 'earlier' | 'media'
  step: Step
  phase?: Phase
  started: number
  stepStarted: number
  timings: Partial<Record<Step,number>>
  logged?: boolean
  permanent?: boolean
}

// Each authenticated request owns its timing state, including concurrent media reads.
const traces = new AsyncLocalStorage<Trace>()
const safeCodes = new Set([
  'ECONNRESET','ECONNREFUSED','ETIMEDOUT','ENOTFOUND','EAI_AGAIN','EPIPE','UND_ERR_CONNECT_TIMEOUT',
  'CERT_HAS_EXPIRED','ERR_TLS_CERT_ALTNAME_INVALID','UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  '57014','55P03','53300','57P01','08006','40001','42501','42P01','42703','28P01',
])

function category(error: unknown) {
  if (error instanceof AccountError) return 'http_' + error.status
  if (!(error instanceof Error)) return 'unknown'
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'timeout'
  if (error instanceof SyntaxError) return 'invalid_json'
  const detail = error as { code?: string; cause?: { code?: string } }
  const code = detail.code || detail.cause?.code
  if (code && safeCodes.has(code)) return code
  if (/timeout|timed out/i.test(error.message)) return 'timeout'
  return 'unexpected'
}

function finishStep(trace:Trace, now:number) {
  trace.timings[trace.step] = (trace.timings[trace.step] ?? 0) + now-trace.stepStarted
  trace.stepStarted = now
}

export function chatStep(step: Step) {
  const trace = traces.getStore()
  if (!trace) return
  finishStep(trace,Date.now())
  trace.step = step
  trace.phase = undefined
}

export function chatDbPhase(phase: Phase) {
  const trace = traces.getStore()
  if (trace) trace.phase = phase
}

export function chatPoolError(phase: 'idle' | 'rollback', error: unknown) {
  console.warn(JSON.stringify({event:'chat_pool_error', phase, cause:category(error),
    request_id:phase === 'rollback' ? traces.getStore()?.id : undefined}))
}

// Never serialize errors, request URLs, message data, account identifiers or SQL.
export function chatFailure(error: unknown, reason?: 'invalid_id' | 'configuration' | 'invalid_media' | 'archive_mismatch' | 'origin_status', status?: number) {
  const trace = traces.getStore()
  if (!trace || trace.logged) return
  trace.logged = true
  const cause = reason ?? category(error)
  trace.permanent = trace.step === 'configuration' || reason === 'configuration' || reason === 'invalid_id'
    || (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429)
    || ['42501','42P01','42703','28P01','CERT_HAS_EXPIRED','ERR_TLS_CERT_ALTNAME_INVALID',
        'UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(cause)
  const now = Date.now()
  console.warn(JSON.stringify({
    event:'chat_read_failed', request_id:trace.id, operation:trace.operation, attempt:trace.attempt,
    step:trace.step, phase:trace.phase, cause, upstream_status:status,
    step_ms:now-trace.stepStarted, elapsed_ms:now-trace.started,
  }))
}

export function traceChat<T>(headers: IncomingHttpHeaders, operation: Trace['operation'], action: () => Promise<T>) {
  const id = headers['x-chat-request-id']
  const attempt = headers['x-chat-attempt']
  const started = Date.now()
  const trace: Trace = {
    id: typeof id === 'string' && /^[a-f0-9]{16}$/.test(id) ? id : randomUUID().replace(/-/g,'').slice(0,16),
    attempt: typeof attempt === 'string' && /^[123]$/.test(attempt) ? Number(attempt) : 1,
    operation, started, stepStarted:started, step:'input', timings:{},
  }
  return traces.run(trace, async () => {
    // Capture the active step even if the proxy times out before the read finishes.
    const slow = setTimeout(() => {
      if (trace.step === 'media_stream') return // A playing video can legitimately outlast the header deadline.
      console.warn(JSON.stringify({
        event:'chat_read_slow', request_id:trace.id, operation, attempt:trace.attempt,
        step:trace.step, phase:trace.phase, step_ms:Date.now()-trace.stepStarted, elapsed_ms:Date.now()-started,
      }))
    }, operation === 'media' ? 15_000 : 10_000)
    slow.unref()
    try {
      return await action()
    } catch (error) {
      chatFailure(error)
      if (trace.permanent && error instanceof AccountError && error.status === 503)
        throw new AccountError(503,'CHAT_RETRY_LATER')
      throw error
    } finally {
      clearTimeout(slow)
      const now = Date.now()
      if (operation !== 'media' && now-started >= 1000 && !trace.logged) {
        finishStep(trace,now)
        console.warn(JSON.stringify({event:'chat_page_timing',request_id:trace.id,operation,
          attempt:trace.attempt,elapsed_ms:now-started,steps_ms:trace.timings}))
      }
    }
  })
}
