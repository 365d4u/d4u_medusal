export class AccountError extends Error {
  constructor(readonly status: number, readonly code: string, readonly retryAfter?: number) { super(code) }
}
export const invalidCode = () => new AccountError(401, 'INVALID_OR_EXPIRED_CODE')
export const invalidCredentials = () => new AccountError(401, 'INVALID_CREDENTIALS')
export const revoked = () => new AccountError(401, 'SESSION_REVOKED')
