export type LoginNoticeVariant = 'info' | 'warning'

export type AuthCardStep =
  | 'email'
  | 'otp'
  | 'password'
  | 'reset'
  | 'google_verify'

export interface LoginNotice {
  message: string
  variant: LoginNoticeVariant
}

/**
 * Maps `/account/login?reason=...` query values into customer-facing copy and
 * visual tone:
 * - Normal sign-out (`signed_out`) uses a calm, neutral `info` confirmation.
 * - Session expiry and partial/unconfirmed logout states retain `warning`.
 */
export function resolveLoginNotice(
  reason: string | null | undefined
): LoginNotice | null {
  switch (reason) {
    case 'signed_out':
      return {
        message: 'You’ve been signed out.',
        variant: 'info',
      }
    case 'deposit':
      return {
        message: 'Sign in to start your custom design deposit.',
        variant: 'info',
      }
    case 'expired':
      return {
        message: 'Your session has expired. Please sign in again to continue.',
        variant: 'warning',
      }
    case 'already_signed_out':
      return {
        message: 'You’re already signed out on this browser.',
        variant: 'warning',
      }
    case 'local_only':
      return {
        message:
          'Signed out on this browser. We couldn’t confirm whether your other devices were signed out.',
        variant: 'warning',
      }
    default:
      return null
  }
}

/**
 * A login redirect notice (such as a recent sign-out confirmation) belongs only
 * on the initial email entry screen before the customer begins a new sign-in
 * step. Once they advance to OTP, password, password reset, or Google email
 * verification—or start a new auth action—the old notice must stay hidden.
 */
export function shouldDisplayAuthCardNotice(params: {
  step: AuthCardStep
  notice?: string | null
  dismissed: boolean
}): boolean {
  if (params.step !== 'email' || params.dismissed) {
    return false
  }
  return Boolean(params.notice && params.notice.trim().length > 0)
}

/**
 * Removes only the one-time `reason` query parameter from a `/account/login`
 * URL while preserving all other query parameters (`next`, `redirect`,
 * `returnTo`, `mode`, etc.) and any hash fragment.
 *
 * Returns a relative path+search+hash suitable for `window.history.replaceState`,
 * or `null` when the URL does not contain a `reason` query parameter.
 */
export function stripLoginReasonFromUrl(currentHref: string): string | null {
  if (!currentHref) return null
  try {
    const parsed = new URL(currentHref, 'https://account.local')
    if (!parsed.searchParams.has('reason')) {
      return null
    }
    parsed.searchParams.delete('reason')
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return null
  }
}
