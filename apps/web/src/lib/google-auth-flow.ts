import {
  describeAccountError,
  loginWithGoogleIdToken,
  requestGoogleAuthChallenge,
  type AccountCustomerProfile,
  type GoogleAuthChallenge,
} from './account-api.ts'
import { StoreApiError } from './store-api.ts'

export interface GoogleCredentialResponseLike {
  credential?: string
}

export interface GsiInitializeConfig {
  client_id: string
  nonce: string
  callback: (response: GoogleCredentialResponseLike) => void
  auto_select?: boolean
  cancel_on_tap_outside?: boolean
}

export interface PendingGoogleVerification {
  idToken: string
  challengeToken: string
}

export type GoogleSubmissionOutcome =
  | {
      kind: 'authenticated'
      customer: AccountCustomerProfile
    }
  | {
      kind: 'verification_required'
      pending: PendingGoogleVerification
    }
  | {
      kind: 'challenge_invalid'
      message: string
    }
  | {
      kind: 'error'
      message: string
    }

export interface GoogleAttemptTicket {
  attemptId: number
  challengeToken: string
}

export interface GoogleAuthAttemptGuard {
  beginInitialSubmit: (challengeToken: string) => GoogleAttemptTicket | null
  beginVerifySubmit: (challengeToken: string) => GoogleAttemptTicket | null
  isCurrentAttempt: (attemptId: number) => boolean
  finishAttempt: (attemptId: number) => void
  invalidate: () => void
  isInFlight: () => boolean
}

export type GoogleTransitionDecision =
  | { kind: 'ignore' }
  | { kind: 'authenticated'; customer: AccountCustomerProfile }
  | { kind: 'enter_verify'; pending: PendingGoogleVerification }
  | {
      kind: 'reset_to_email_with_fresh_challenge'
      message: string
    }
  | {
      kind: 'stay_error'
      message: string
      requestFreshChallenge: boolean
    }

/**
 * Synchronous mutex + monotonic attempt sequence for Google GIS callbacks and
 * 409 verification follow-ups:
 * - Blocks concurrent duplicate callbacks while a submission is in flight.
 * - Blocks duplicate initial callbacks reusing a challenge already submitted
 *   (e.g., GIS firing a second callback after a 409 already entered `google_verify`).
 * - Ignores out-of-order late responses from superseded attempt IDs.
 */
export function createGoogleAuthAttemptGuard(): GoogleAuthAttemptGuard {
  let attemptSeq = 0
  let inFlight = false
  const submittedInitialChallenges = new Set<string>()

  return {
    beginInitialSubmit(rawChallengeToken: string) {
      const challengeToken = rawChallengeToken.trim()
      if (!challengeToken || inFlight || submittedInitialChallenges.has(challengeToken)) {
        return null
      }
      inFlight = true
      submittedInitialChallenges.add(challengeToken)
      const attemptId = ++attemptSeq
      return { attemptId, challengeToken }
    },
    beginVerifySubmit(rawChallengeToken: string) {
      const challengeToken = rawChallengeToken.trim()
      if (!challengeToken || inFlight) {
        return null
      }
      inFlight = true
      const attemptId = ++attemptSeq
      return { attemptId, challengeToken }
    },
    isCurrentAttempt(attemptId: number) {
      return attemptId === attemptSeq
    },
    finishAttempt(attemptId: number) {
      if (attemptId === attemptSeq) {
        inFlight = false
      }
    },
    invalidate() {
      attemptSeq += 1
      inFlight = false
    },
    isInFlight() {
      return inFlight
    },
  }
}

/**
 * Unified state transition resolver for both initial Google credential callbacks
 * and 409 verification code submissions.
 * Guarantees that any current `INVALID_GOOGLE_CHALLENGE` (401) always clears
 * pending verification state, returns to the `email` step, and requests one fresh challenge.
 */
export function resolveGoogleSubmissionTransition(params: {
  phase: 'initial' | 'verify'
  outcome: GoogleSubmissionOutcome
  isCurrentAttempt: boolean
}): GoogleTransitionDecision {
  if (!params.isCurrentAttempt) {
    return { kind: 'ignore' }
  }
  if (params.outcome.kind === 'authenticated') {
    return { kind: 'authenticated', customer: params.outcome.customer }
  }
  if (params.outcome.kind === 'verification_required') {
    return { kind: 'enter_verify', pending: params.outcome.pending }
  }
  if (params.outcome.kind === 'challenge_invalid') {
    return {
      kind: 'reset_to_email_with_fresh_challenge',
      message: params.outcome.message,
    }
  }
  return {
    kind: 'stay_error',
    message: params.outcome.message,
    requestFreshChallenge: params.phase === 'initial',
  }
}

/**
 * Fetches a fresh Google sign-in challenge from the BFF and initializes GIS
 * with the raw `nonce` verbatim (never SHA-256 hashed in the browser).
 */
export async function initializeGoogleGisWithChallenge(params: {
  clientId: string
  initialize: (config: GsiInitializeConfig) => void
  onCredential: (credential: string, challengeToken: string) => void
  fetchImpl?: typeof fetch
}): Promise<GoogleAuthChallenge> {
  const challenge = await requestGoogleAuthChallenge(params.fetchImpl)
  const rawNonce = typeof challenge.nonce === 'string' ? challenge.nonce.trim() : ''
  const challengeToken =
    typeof challenge.challenge_token === 'string'
      ? challenge.challenge_token.trim()
      : ''

  if (!rawNonce || !challengeToken) {
    throw new Error('Google sign-in challenge response is incomplete.')
  }

  params.initialize({
    client_id: params.clientId,
    nonce: rawNonce,
    callback: (resp) => {
      if (resp?.credential) {
        params.onCredential(resp.credential, challengeToken)
      }
    },
    auto_select: false,
    cancel_on_tap_outside: true,
  })

  return {
    nonce: rawNonce,
    challenge_token: challengeToken,
    expires_in_seconds: challenge.expires_in_seconds,
  }
}

/**
 * Submits a Google credential + paired challenge (and optional 6-digit email code
 * after a 409 verification prompt) to `POST /account/api/auth/google`.
 * - On 409 `GOOGLE_EMAIL_VERIFICATION_REQUIRED`, preserves the exact same `id_token`
 *   and `challenge_token` so the follow-up submission can attach `code`.
 * - On 401 `INVALID_GOOGLE_CHALLENGE`, signals the caller to discard stale state
 *   and request a brand-new challenge.
 */
export async function submitGoogleCredentialWithChallenge(params: {
  idToken: string
  challengeToken: string
  code?: string
  deviceLabel?: string
  fetchImpl?: typeof fetch
}): Promise<GoogleSubmissionOutcome> {
  try {
    const res = await loginWithGoogleIdToken(
      {
        id_token: params.idToken,
        challenge_token: params.challengeToken,
        ...(params.code ? { code: params.code } : {}),
        ...(params.deviceLabel ? { device_label: params.deviceLabel } : {}),
      },
      params.fetchImpl
    )
    return {
      kind: 'authenticated',
      customer: res.customer,
    }
  } catch (err) {
    if (err instanceof StoreApiError) {
      if (err.status === 409 && err.code === 'GOOGLE_EMAIL_VERIFICATION_REQUIRED') {
        return {
          kind: 'verification_required',
          pending: {
            idToken: params.idToken,
            challengeToken: params.challengeToken,
          },
        }
      }
      if (err.status === 401 && err.code === 'INVALID_GOOGLE_CHALLENGE') {
        return {
          kind: 'challenge_invalid',
          message: describeAccountError(err),
        }
      }
    }
    return {
      kind: 'error',
      message: describeAccountError(err),
    }
  }
}
