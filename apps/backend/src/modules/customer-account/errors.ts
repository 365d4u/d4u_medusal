import type { MailCode } from '../../lib/mail-retry'

export class AccountError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly retryAfter?: number,
    readonly details?: Record<string, unknown>
  ) { super(code) }
}
// Internal only. The caller returns the same generic public error for every failure.
export class AccountMailFailure extends AccountError {
  constructor(readonly retryCode: MailCode | null) { super(503, 'EMAIL_DELIVERY_UNAVAILABLE') }
}

export const invalidCode = () => new AccountError(401, 'INVALID_OR_EXPIRED_CODE')
export const invalidCredentials = () => new AccountError(401, 'INVALID_CREDENTIALS')
export const revoked = () => new AccountError(401, 'SESSION_REVOKED')
