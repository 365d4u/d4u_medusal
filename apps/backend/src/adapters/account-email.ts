import {liveEmail,logMail} from '../lib/comms/email'
import { createHash } from 'node:crypto'
import type { Readable } from 'node:stream'
import nodemailer from 'nodemailer'
import { renderAccountEmail } from '../lib/account-email-template'
import { accountSmtpSettings } from '../lib/paid-smtp'
import { mailCode } from '../lib/mail-retry'
import { AccountError, AccountMailFailure } from '../modules/customer-account/errors'
import type { OtpSender } from '../modules/customer-account/otp'
import { registerShutdownHook } from '../lib/graceful-shutdown'

type Settings = NonNullable<ReturnType<typeof accountSmtpSettings>>
type Pool = { key: string; transport: ReturnType<typeof createPool>; active: number }
let cached: Pool | undefined
const streams = new WeakMap<AbortSignal, Readable>()
const unavailable = () => new AccountError(503, 'EMAIL_DELIVERY_UNAVAILABLE')

function createPool(settings: Settings) {
  // Transport phase limits are shared. Each message has its own (possibly
  // shorter) abort deadline, including time spent waiting for a free socket.
  const transport = nodemailer.createTransport({
    ...settings.options, pool: true, maxConnections: 3, maxMessages: 50,
    maxRequeues: 0, socketCloseTimeout: 0,
    // Keep an idle connection through the 60s resend cooldown. The per-send
    // deadline below always aborts active deliveries much sooner.
    idleTimeout: 90_000, socketTimeout: 120_000,
  })
  // A CONN error can also mean the final SMTP acknowledgement was lost.
  // Observe the same stream Nodemailer pipes into DATA without consuming it.
  transport.use('stream', (mail, next) => {
    const signal = mail.data.signal
    if (signal) mail.message.processFunc(stream => {
      streams.set(signal, stream)
      return stream
    })
    next()
  })
  return transport
}

function retire(pool = cached) {
  if (!pool || cached !== pool) return
  cached = undefined
  // Closing a shared pool immediately would also fail unrelated queued mail.
  if (!pool.active) pool.transport.close()
}

export function closeAccountEmailTransporter() {
  const current = cached
  cached = undefined
  if (current) current.transport.close()
}

export function resetAccountEmailTransporterForTests() {
  retire()
}

const transient = new Set(['ECONNECTION', 'ESOCKET', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED', 'CONNECT_TIMEOUT', 'SOCKET_TIMEOUT'])
const safeCodes = new Set([...transient, 'EAUTH', 'ETLS', 'EDNS', 'EENVELOPE', 'EMESSAGE', 'EPROTOCOL', 'EABORT'])

function classify(error: unknown, signal: AbortSignal, expired: boolean) {
  const err = error as {
    code?: string; responseCode?: number; command?: string; message?: string; timeoutType?: string
    accepted?: unknown[]; rejected?: unknown[]; response?: string
  } | null
  const code = expired ? 'ETIMEDOUT' : err?.code ||
    (err?.message === 'Greeting never received' ? 'ETIMEDOUT' :
      err?.message === 'Connection closed unexpectedly' ? 'ECONNECTION' : 'UNKNOWN')
  const response = Number(err?.responseCode)
  const body = streams.get(signal)
  const reason = mailCode({code, command: err?.command, response_code: response, timeout: err?.timeoutType})
  const beforeData = !body || body.readableDidRead === false
  const definite = !expired && !err?.accepted?.length && err?.command !== 'QUIT' && (
    (response >= 400 && response < 600 && (beforeData || err?.command === 'DATA')) ||
    (beforeData && !err?.response && !err?.responseCode && !err?.rejected?.length && (!err?.command || err.command === 'CONN'))
  )
  return {
    reason, definite,
    error_code: safeCodes.has(code) ? code : 'UNKNOWN',
    smtp_response_code: Number.isInteger(response) && response >= 100 && response < 600 ? response : null,
    retry: transient.has(code) && !expired && !err?.responseCode && !err?.response &&
      !err?.accepted?.length && !err?.rejected?.length && (!err?.command || err.command === 'CONN') &&
      (!body || body.readableDidRead === false),
  }
}

export function accountMailer(): OtpSender {
  const settings = accountSmtpSettings()
  if (!settings) {
    retire()
    throw unavailable()
  }
  const key = createHash('sha256').update(JSON.stringify(settings)).digest('hex')
  return async (email, purpose, code, parent, deadline) => {
    const template='account_auth_code'
    const start = Date.now()
    const budget = Math.max(0, deadline - start)
    for (let attempt = 1; attempt <= 2; attempt++) {
      const controller = new AbortController()
      const signal = AbortSignal.any([parent, controller.signal])
      const remaining = deadline - Date.now()
      const timer = setTimeout(() => controller.abort(), Math.max(1, remaining))
      let pool: Pool | undefined
      let reused = false
      try {
        if (remaining <= 0 || signal.aborted) throw unavailable()
        const original=renderAccountEmail(purpose,code)
        const message=await liveEmail(template,email,original,{CODE:code,PURPOSE:purpose})
        if(!message)return Promise.reject(unavailable())
        if (cached?.key !== key) retire()
        reused = !!cached
        if (!cached) {
          cached = { key, transport: createPool(settings), active: 0 }
          registerShutdownHook('account-email-smtp', () => closeAccountEmailTransporter(), { phase: 'resources' })
        }
        pool = cached
        pool.active++
        if (signal.aborted || Date.now() >= deadline) throw unavailable()
        const result = await Promise.race([
          pool.transport.sendMail({ ...message, signal, from: settings.from, to: { name: '', address: email } }),
          new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(unavailable()), { once: true })),
        ])
        if (!result.accepted?.length) throw Object.assign(new Error(), { code: 'EENVELOPE' })
        if (signal.aborted || Date.now() >= deadline) throw unavailable()
        logMail(template,email,'sent')
        return
      } catch (error) {
        const { retry, reason, definite, ...failure } = classify(error, signal, signal.aborted || Date.now() >= deadline)
        logMail(template,email,'failed',undefined,undefined,definite ? reason : 'smtp_unconfirmed')
        console.warn({
          kind: purpose === 'login' ? 'login_otp' : purpose === 'password_reset' ? 'password_reset' : 'set_password',
          ...failure, attempt,
          elapsed_ms: Date.now() - start, reused_pool: reused, timeout_budget_ms: budget,
        })
        // Password reset already has its own persisted retry schedule.
        if (purpose === 'password_reset') throw new AccountMailFailure(definite ? reason : null)
        if (!pool || !retry || purpose !== 'login' || attempt !== 1 || deadline - Date.now() < 3500) throw unavailable()
        retire(pool)
      } finally {
        clearTimeout(timer)
        streams.delete(signal)
        if (pool) {
          pool.active--
          if (!pool.active && cached !== pool) pool.transport.close()
        }
      }
    }
    throw unavailable()
  }
}
