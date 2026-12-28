import { normalizeAccountEmail } from './account-api.ts'

export type OtpPurpose = 'login' | 'password_reset'

export interface OtpCooldownState {
  /**
   * Keys `${normalizedEmail}:${purpose}` where the backend explicitly returned
   * a successful send receipt during this session.
   */
  sentKeys: Set<string>
  /**
   * Resend cooldown deadlines (epoch ms) created ONLY after a confirmed send receipt.
   */
  sentCooldownDeadlines: Map<string, number>
  /**
   * Rate-limit (429) cooldown deadlines (epoch ms). NEVER implies a code was sent.
   */
  rateLimitDeadlines: Map<string, number>
}

export interface OtpStatusSnapshot {
  hasSent: boolean
  sentCooldownSeconds: number
  rateLimitSeconds: number
  waitSeconds: number
}

export type ContinueEmailOtpAction =
  | { action: 'send_otp' }
  | { action: 'resume_sent_otp'; waitSeconds: number; infoMessage: string }
  | { action: 'rate_limited'; waitSeconds: number; errorMessage: string }

export type SwitchToOtpAction =
  | { action: 'send_otp' }
  | { action: 'show_sent_otp'; waitSeconds: number; infoMessage: string }
  | { action: 'show_rate_limited_otp'; waitSeconds: number; errorMessage: string }

export function makeOtpStateKey(email: string, purpose: OtpPurpose): string {
  return `${normalizeAccountEmail(email)}:${purpose}`
}

export function createOtpCooldownState(): OtpCooldownState {
  return {
    sentKeys: new Set<string>(),
    sentCooldownDeadlines: new Map<string, number>(),
    rateLimitDeadlines: new Map<string, number>(),
  }
}

export function recordOtpSent(
  state: OtpCooldownState,
  email: string,
  purpose: OtpPurpose,
  cooldownSeconds: number,
  nowMs = Date.now()
): OtpCooldownState {
  const key = makeOtpStateKey(email, purpose)
  const clamped = Math.max(0, Math.ceil(cooldownSeconds))

  const nextSentKeys = new Set(state.sentKeys)
  nextSentKeys.add(key)

  const nextSentCooldowns = new Map(state.sentCooldownDeadlines)
  if (clamped > 0) {
    nextSentCooldowns.set(key, nowMs + clamped * 1000)
  }

  const nextRateLimits = new Map(state.rateLimitDeadlines)
  nextRateLimits.delete(key)

  return {
    sentKeys: nextSentKeys,
    sentCooldownDeadlines: nextSentCooldowns,
    rateLimitDeadlines: nextRateLimits,
  }
}

export function recordOtpRateLimited(
  state: OtpCooldownState,
  email: string,
  purpose: OtpPurpose,
  retryAfterSeconds: number,
  nowMs = Date.now()
): OtpCooldownState {
  const key = makeOtpStateKey(email, purpose)
  const clamped = Math.max(1, Math.ceil(retryAfterSeconds))

  const nextRateLimits = new Map(state.rateLimitDeadlines)
  nextRateLimits.set(key, nowMs + clamped * 1000)

  return {
    sentKeys: state.sentKeys,
    sentCooldownDeadlines: state.sentCooldownDeadlines,
    rateLimitDeadlines: nextRateLimits,
  }
}

export function hasAnyActiveOtpDeadline(
  state: OtpCooldownState,
  nowMs = Date.now()
): boolean {
  for (const expiresAt of state.sentCooldownDeadlines.values()) {
    if (expiresAt > nowMs) return true
  }
  for (const expiresAt of state.rateLimitDeadlines.values()) {
    if (expiresAt > nowMs) return true
  }
  return false
}

export function pruneExpiredOtpCooldowns(
  state: OtpCooldownState,
  nowMs = Date.now()
): OtpCooldownState {
  let sentChanged = false
  for (const expiresAt of state.sentCooldownDeadlines.values()) {
    if (expiresAt <= nowMs) {
      sentChanged = true
      break
    }
  }
  let rateChanged = false
  for (const expiresAt of state.rateLimitDeadlines.values()) {
    if (expiresAt <= nowMs) {
      rateChanged = true
      break
    }
  }
  if (!sentChanged && !rateChanged) {
    return state
  }

  const nextSentCooldowns = sentChanged
    ? new Map(
        Array.from(state.sentCooldownDeadlines.entries()).filter(
          ([, expiresAt]) => expiresAt > nowMs
        )
      )
    : state.sentCooldownDeadlines

  const nextRateLimits = rateChanged
    ? new Map(
        Array.from(state.rateLimitDeadlines.entries()).filter(
          ([, expiresAt]) => expiresAt > nowMs
        )
      )
    : state.rateLimitDeadlines

  return {
    sentKeys: state.sentKeys,
    sentCooldownDeadlines: nextSentCooldowns,
    rateLimitDeadlines: nextRateLimits,
  }
}

export function getOtpStatus(
  state: OtpCooldownState,
  email: string,
  purpose: OtpPurpose,
  nowMs = Date.now()
): OtpStatusSnapshot {
  const normalized = normalizeAccountEmail(email)
  if (!normalized) {
    return {
      hasSent: false,
      sentCooldownSeconds: 0,
      rateLimitSeconds: 0,
      waitSeconds: 0,
    }
  }
  const key = `${normalized}:${purpose}`
  const hasSent = state.sentKeys.has(key)
  const sentUntil = state.sentCooldownDeadlines.get(key) ?? 0
  const rateLimitUntil = state.rateLimitDeadlines.get(key) ?? 0
  const sentCooldownSeconds =
    sentUntil > nowMs ? Math.max(0, Math.ceil((sentUntil - nowMs) / 1000)) : 0
  const rateLimitSeconds =
    rateLimitUntil > nowMs
      ? Math.max(0, Math.ceil((rateLimitUntil - nowMs) / 1000))
      : 0

  return {
    hasSent,
    sentCooldownSeconds,
    rateLimitSeconds,
    waitSeconds: Math.max(sentCooldownSeconds, rateLimitSeconds),
  }
}

export function resolveContinueEmailOtpAction(
  state: OtpCooldownState,
  email: string,
  nowMs = Date.now()
): ContinueEmailOtpAction {
  const normalized = normalizeAccountEmail(email)
  const status = getOtpStatus(state, normalized, 'login', nowMs)

  if (status.rateLimitSeconds > 0) {
    return {
      action: 'rate_limited',
      waitSeconds: status.rateLimitSeconds,
      errorMessage: `Too many verification code requests. Please wait ${status.rateLimitSeconds}s before requesting a new code, or select "Already have a code?" below.`,
    }
  }

  if (status.hasSent && status.sentCooldownSeconds > 0) {
    return {
      action: 'resume_sent_otp',
      waitSeconds: status.sentCooldownSeconds,
      infoMessage: `A code was recently sent to ${normalized}. Enter your 6-digit code below, or resend in ${status.sentCooldownSeconds}s.`,
    }
  }

  return { action: 'send_otp' }
}

export function resolveSwitchToOtpAction(
  state: OtpCooldownState,
  email: string,
  nowMs = Date.now()
): SwitchToOtpAction {
  const normalized = normalizeAccountEmail(email)
  const status = getOtpStatus(state, normalized, 'login', nowMs)

  if (status.rateLimitSeconds > 0) {
    return {
      action: 'show_rate_limited_otp',
      waitSeconds: status.rateLimitSeconds,
      errorMessage: `Too many verification code requests. Please wait ${status.rateLimitSeconds}s before requesting a new code, or enter a 6-digit code you already have.`,
    }
  }

  if (status.hasSent && status.sentCooldownSeconds > 0) {
    return {
      action: 'show_sent_otp',
      waitSeconds: status.sentCooldownSeconds,
      infoMessage: `A code was recently sent to ${normalized}. Enter your 6-digit code below, or resend in ${status.sentCooldownSeconds}s.`,
    }
  }

  return { action: 'send_otp' }
}

export function resolveSwitchToResetBanner(
  state: OtpCooldownState,
  email: string,
  nowMs = Date.now()
): { infoBanner: string | null; error: string | null } {
  const status = getOtpStatus(state, email, 'password_reset', nowMs)

  if (status.rateLimitSeconds > 0) {
    return {
      infoBanner: null,
      error: `Too many reset code requests. Please wait ${status.rateLimitSeconds}s before requesting a new reset code, or enter a 6-digit reset code you already have.`,
    }
  }

  if (status.hasSent && status.sentCooldownSeconds > 0) {
    return {
      infoBanner: `If an account exists for this email, a 6-digit reset code was recently sent. Enter it below, or resend in ${status.sentCooldownSeconds}s.`,
      error: null,
    }
  }

  return {
    infoBanner:
      'Already have a 6-digit reset code? Enter it below, or click "Send reset code" to email a new one.',
    error: null,
  }
}
