export class AccountError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly retryAfter?: number,
    readonly details?: Record<string, unknown>
  ) { super(code) }
}
export const invalidCode = () => new AccountError(401, 'INVALID_OR_EXPIRED_CODE')
export const invalidCredentials = () => new AccountError(401, 'INVALID_CREDENTIALS')
export const revoked = () => new AccountError(401, 'SESSION_REVOKED')
