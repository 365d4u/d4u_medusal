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
