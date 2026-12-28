'use client'

import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type ReactNode,
} from 'react'
import Link from 'next/link'
import {
  describeAccountError,
  isValidAccountEmail,
  loginWithAccountPassword,
  normalizeAccountEmail,
  normalizeOtpCode,
  requestAccountOtp,
  resetAccountPassword,
  validateAccountPassword,
  verifyAccountOtp,
  type AccountCustomerProfile,
} from '@/lib/account-api'
import {
  createGoogleAuthAttemptGuard,
  initializeGoogleGisWithChallenge,
  resolveGoogleSubmissionTransition,
  submitGoogleCredentialWithChallenge,
  type GoogleAuthAttemptGuard,
  type GoogleSubmissionOutcome,
} from '@/lib/google-auth-flow'
import {
  createOtpCooldownState,
  getOtpStatus,
  hasAnyActiveOtpDeadline,
  pruneExpiredOtpCooldowns,
  recordOtpRateLimited,
  recordOtpSent,
  resolveContinueEmailOtpAction,
  resolveSwitchToOtpAction,
  resolveSwitchToResetBanner,
  type OtpCooldownState,
  type OtpPurpose,
} from '@/lib/otp-cooldown-state'
import { StoreApiError } from '@/lib/store-api'
import { sanitizeGoogleClientId } from '@/lib/google-auth-config'
import {
  shouldDisplayAuthCardNotice,
  type AuthCardStep,
  type LoginNoticeVariant,
} from '@/lib/login-notice'
import { Alert } from '@/components/ui/Alert'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Input } from '@/components/ui/Input'
import { PasswordRequirementsChecklist } from './PasswordRequirementsChecklist'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

type AuthStep = AuthCardStep
type GoogleButtonState = 'idle' | 'loading' | 'ready' | 'unavailable'

interface SendOtpResult {
  ok: boolean
  rateLimited?: boolean
  retryAfterSeconds?: number
  error?: string
}

interface GoogleCredentialResponse {
  credential?: string
}

interface GsiButtonConfiguration {
  type?: 'standard' | 'icon'
  theme?: 'outline' | 'filled_blue' | 'filled_black'
  size?: 'large' | 'medium' | 'small'
  text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin'
  shape?: 'rectangular' | 'pill' | 'circle' | 'square'
  logo_alignment?: 'left' | 'center'
  width?: number | string
  locale?: string
}

interface GoogleAccountsId {
  initialize: (config: {
    client_id: string
    nonce?: string
    callback: (response: GoogleCredentialResponse) => void
    auto_select?: boolean
    cancel_on_tap_outside?: boolean
  }) => void
  renderButton: (
    parent: HTMLElement,
    options: GsiButtonConfiguration
  ) => void
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: GoogleAccountsId
      }
    }
  }
}

export interface EmailFirstAuthCardProps {
  onAuthenticated: (customer: AccountCustomerProfile) => void
  notice?: string | null
  noticeVariant?: LoginNoticeVariant
  onDismissNotice?: () => void
  title?: string
  subtitle?: string
  /**
   * Optional warm-stone callout rendered only on the initial `'email'` step
   * (e.g. informing customers with existing orders to sign in passwordlessly).
   */
  existingOrderHint?: ReactNode
  compact?: boolean
  /**
   * Presentation variant:
   * - `'card'` (default): bordered Card container for standalone or embedded flows.
   * - `'frameless'`: borderless pure-white 400px column for the `/account/login` Atelier split.
   */
  variant?: 'card' | 'frameless'
  /**
   * Optional runtime server-injected Google OAuth Web Client ID.
   * When omitted (`undefined`), falls back to build-time `NEXT_PUBLIC_GOOGLE_CLIENT_ID`.
   */
  googleClientId?: string | null
  /**
   * Optional initial authentication view (`'email'` default, or `'reset'` for `/account/login?mode=reset`).
   */
  initialMode?: 'email' | 'reset'
}

const BUILD_TIME_GOOGLE_CLIENT_ID =
  process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID?.trim() || ''

const GIS_SCRIPT_SRC = 'https://accounts.google.com/gsi/client?hl=en'
const GIS_LOAD_TIMEOUT_MS = 8000
let gisLoadPromise: Promise<GoogleAccountsId> | null = null

function resetGoogleIdentityServicesLoader(): void {
  gisLoadPromise = null
  if (typeof document !== 'undefined' && typeof window !== 'undefined') {
    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[data-d4u-gsi="true"]'
    )
    if (existingScript?.parentNode && !window.google?.accounts?.id) {
      existingScript.parentNode.removeChild(existingScript)
    }
  }
}

/**
 * Module-scoped resettable Google Identity Services script loader:
 * - Resolves immediately if `window.google?.accounts?.id` is already present.
 * - Enforces an 8-second load timeout guard so blocked/stalled requests fail cleanly.
 * - Uses paired `addEventListener` / `removeEventListener` + timeout cleanup.
 * - Resets the cached promise and removes failed scripts on error/timeout so retries work cleanly.
 */
function loadGoogleIdentityServices(
  timeoutMs = GIS_LOAD_TIMEOUT_MS
): Promise<GoogleAccountsId> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Browser DOM unavailable'))
  }
  const existingGsi = window.google?.accounts?.id
  if (existingGsi) {
    return Promise.resolve(existingGsi)
  }
  if (gisLoadPromise) {
    return gisLoadPromise
  }

  gisLoadPromise = new Promise<GoogleAccountsId>((resolve, reject) => {
    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[data-d4u-gsi="true"]'
    )
    const script = existingScript ?? document.createElement('script')
    let settled = false
    let timeoutId: number | null = null

    const cleanupListeners = () => {
      script.removeEventListener('load', handleLoad)
      script.removeEventListener('error', handleError)
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId)
        timeoutId = null
      }
    }

    const fail = (message: string) => {
      if (settled) return
      settled = true
      cleanupListeners()
      resetGoogleIdentityServicesLoader()
      reject(new Error(message))
    }

    const handleLoad = () => {
      if (settled) return
      const gsi = window.google?.accounts?.id
      if (gsi) {
        settled = true
        cleanupListeners()
        resolve(gsi)
      } else {
        fail('Google Identity Services did not initialize.')
      }
    }

    const handleError = () => {
      fail('Failed to load Google Identity Services script.')
    }

    timeoutId = window.setTimeout(() => {
      fail('Timed out loading Google Identity Services script.')
    }, timeoutMs)

    script.addEventListener('load', handleLoad)
    script.addEventListener('error', handleError)

    if (!existingScript) {
      script.src = GIS_SCRIPT_SRC
      script.async = true
      script.defer = true
      script.dataset.d4uGsi = 'true'
      document.head.appendChild(script)
    }
  })

  return gisLoadPromise
}

/**
 * Best-effort display-only email hint extracted from the Google ID token already
 * held in memory (never trusted for authorization; backend verifies signature).
 */
function extractEmailHintFromIdToken(idToken: string): string | null {
  try {
    const parts = idToken.split('.')
    if (parts.length < 2) return null
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
    const decoded = atob(padded)
    const payload = JSON.parse(decoded) as Record<string, unknown>
    if (typeof payload.email === 'string' && isValidAccountEmail(payload.email)) {
      return normalizeAccountEmail(payload.email)
    }
    return null
  } catch {
    return null
  }
}

export function EmailFirstAuthCard({
  onAuthenticated,
  notice,
  noticeVariant = 'warning',
  onDismissNotice,
  title = 'Sign in or create an account',
  subtitle = 'Enter your email address to receive a one-time 6-digit verification code—no password required.',
  existingOrderHint,
  compact = false,
  variant = 'card',
  googleClientId,
  initialMode = 'email',
}: EmailFirstAuthCardProps) {
  const isFrameless = variant === 'frameless'
  const resolvedGoogleClientId =
    googleClientId === undefined
      ? sanitizeGoogleClientId(BUILD_TIME_GOOGLE_CLIENT_ID)
      : sanitizeGoogleClientId(googleClientId)

  const [step, setStep] = useState<AuthStep>(() =>
    initialMode === 'reset' ? 'reset' : 'email'
  )
  const [noticeDismissed, setNoticeDismissed] = useState(
    () => initialMode !== 'email'
  )
  const [resetEmailEditable, setResetEmailEditable] = useState(
    () => initialMode === 'reset'
  )
  const [email, setEmail] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showNewPassword, setShowNewPassword] = useState(false)

  // Strictly in-memory React state for Google first-time third-party domain verification (409).
  const [pendingGoogleIdToken, setPendingGoogleIdToken] = useState<string | null>(null)
  const [pendingGoogleChallengeToken, setPendingGoogleChallengeToken] = useState<string | null>(null)
  const [pendingGoogleEmail, setPendingGoogleEmail] = useState<string | null>(null)

  // Separated per-(email, purpose) confirmed OTP deliveries vs. 429 rate-limit cooldowns.
  const [otpState, setOtpState] = useState<OtpCooldownState>(() =>
    createOtpCooldownState()
  )
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now())

  const [infoBanner, setInfoBanner] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [resending, setResending] = useState(false)
  const [googleState, setGoogleState] = useState<GoogleButtonState>('idle')
  const [googleRetryAttempt, setGoogleRetryAttempt] = useState(0)
  const [googleSubmitting, setGoogleSubmitting] = useState(false)

  const mountedRef = useRef(true)
  // Primary submissions share one lock. A resend can overlap verification.
  const authSubmitInFlightRef = useRef(false)
  const resendInFlightRef = useRef(false)
  const formColumnRef = useRef<HTMLDivElement | null>(null)
  const googleContainerRef = useRef<HTMLDivElement | null>(null)
  const googleAttemptGuardRef = useRef<GoogleAuthAttemptGuard | null>(null)
  if (!googleAttemptGuardRef.current) {
    googleAttemptGuardRef.current = createGoogleAuthAttemptGuard()
  }
  const onAuthenticatedRef = useRef(onAuthenticated)
  onAuthenticatedRef.current = onAuthenticated
  const onDismissNoticeRef = useRef(onDismissNotice)
  onDismissNoticeRef.current = onDismissNotice

  const dismissNotice = useCallback(() => {
    setNoticeDismissed(true)
    onDismissNoticeRef.current?.()
  }, [])

  useEffect(() => {
    if (step !== 'email') {
      dismissNotice()
    }
  }, [step, dismissNotice])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Tick every second only while at least one resend or rate-limit deadline is active.
  useEffect(() => {
    if (!hasAnyActiveOtpDeadline(otpState, Date.now())) return

    const timer = window.setInterval(() => {
      const tick = Date.now()
      setNowTickMs(tick)
      setOtpState((prev) => pruneExpiredOtpCooldowns(prev, tick))
    }, 1000)

    return () => window.clearInterval(timer)
  }, [otpState])

  const normalizedEmail = normalizeAccountEmail(email)
  const googleVerifyEmail = pendingGoogleEmail
    ? normalizeAccountEmail(pendingGoogleEmail)
    : ''
  const loginOtpStatus = getOtpStatus(otpState, normalizedEmail, 'login', nowTickMs)
  const googleVerifyOtpStatus = getOtpStatus(
    otpState,
    googleVerifyEmail,
    'login',
    nowTickMs
  )
  const resetOtpStatus = getOtpStatus(
    otpState,
    normalizedEmail,
    'password_reset',
    nowTickMs
  )
  const hasSentResetCode = resetOtpStatus.hasSent

  const applyGoogleSubmissionOutcome = useCallback(
    (
      phase: 'initial' | 'verify',
      attemptId: number,
      outcome: GoogleSubmissionOutcome
    ) => {
      const guard = googleAttemptGuardRef.current
      if (!guard || !mountedRef.current) return
      const decision = resolveGoogleSubmissionTransition({
        phase,
        outcome,
        isCurrentAttempt: guard.isCurrentAttempt(attemptId),
      })
      if (decision.kind === 'ignore') return

      if (decision.kind === 'authenticated') {
        setPendingGoogleIdToken(null)
        setPendingGoogleChallengeToken(null)
        setPendingGoogleEmail(null)
        onAuthenticatedRef.current(decision.customer)
        return
      }
      if (decision.kind === 'enter_verify') {
        const emailHint = extractEmailHintFromIdToken(decision.pending.idToken)
        setPendingGoogleEmail(emailHint)
        if (emailHint) {
          setEmail(emailHint)
        }
        setPendingGoogleIdToken(decision.pending.idToken)
        setPendingGoogleChallengeToken(decision.pending.challengeToken)
        setOtpCode('')
        setError(null)
        setInfoBanner(
          'To link this Google account for the first time, verify ownership of your email with a 6-digit sign-in code.'
        )
        setStep('google_verify')
        return
      }
      if (decision.kind === 'reset_to_email_with_fresh_challenge') {
        setPendingGoogleIdToken(null)
        setPendingGoogleChallengeToken(null)
        setPendingGoogleEmail(null)
        setOtpCode('')
        setInfoBanner(null)
        setError(decision.message)
        setStep('email')
        setGoogleRetryAttempt((prev) => prev + 1)
        return
      }
      setError(decision.message)
      if (decision.requestFreshChallenge) {
        setGoogleRetryAttempt((prev) => prev + 1)
      }
    },
    []
  )

  const handleGoogleCredential = useCallback(
    async (credential: string, challengeToken: string) => {
      if (
        !credential.trim() ||
        !challengeToken.trim() ||
        !mountedRef.current ||
        authSubmitInFlightRef.current
      ) {
        return
      }
      const guard = googleAttemptGuardRef.current
      const ticket = guard?.beginInitialSubmit(challengeToken)
      if (!ticket) {
        return
      }
      authSubmitInFlightRef.current = true
      dismissNotice()
      setGoogleSubmitting(true)
      setError(null)
      setInfoBanner(null)
      try {
        const outcome = await submitGoogleCredentialWithChallenge({
          idToken: credential,
          challengeToken: ticket.challengeToken,
        })
        applyGoogleSubmissionOutcome('initial', ticket.attemptId, outcome)
      } finally {
        authSubmitInFlightRef.current = false
        guard?.finishAttempt(ticket.attemptId)
        if (mountedRef.current && guard?.isCurrentAttempt(ticket.attemptId)) {
          setGoogleSubmitting(false)
        }
      }
    },
    [applyGoogleSubmissionOutcome, dismissNotice]
  )

  // Lazily load official Google Identity Services ONLY when a Google Client ID is configured,
  // fetching a fresh single-use server challenge for every sign-in attempt.
  useEffect(() => {
    if (!resolvedGoogleClientId || step !== 'email') {
      return
    }
    let cancelled = false
    setGoogleState('loading')

    void loadGoogleIdentityServices()
      .then(async (gsi) => {
        if (cancelled || !mountedRef.current) return
        if (!googleContainerRef.current) return
        try {
          await initializeGoogleGisWithChallenge({
            clientId: resolvedGoogleClientId,
            initialize: (config) => {
              if (cancelled || !mountedRef.current) return
              gsi.initialize(config)
            },
            onCredential: (credential, challengeToken) => {
              if (cancelled || !mountedRef.current) return
              void handleGoogleCredential(credential, challengeToken)
            },
          })
          if (cancelled || !mountedRef.current) return
          const container = googleContainerRef.current
          if (!container) return
          container.innerHTML = ''
          const maxGisWidth = isFrameless ? 400 : 376
          const measuredWidth = Math.floor(
            formColumnRef.current?.getBoundingClientRect().width ||
              formColumnRef.current?.clientWidth ||
              container.getBoundingClientRect().width ||
              container.clientWidth ||
              maxGisWidth
          )
          const buttonWidth = Math.max(
            220,
            Math.min(maxGisWidth, measuredWidth)
          )
          gsi.renderButton(container, {
            type: 'standard',
            theme: 'outline',
            size: 'large',
            shape: 'pill',
            text: 'continue_with',
            logo_alignment: 'center',
            locale: 'en',
            width: buttonWidth,
          })
          setGoogleState('ready')
        } catch {
          if (!cancelled && mountedRef.current) {
            setGoogleState('unavailable')
          }
        }
      })
      .catch(() => {
        if (!cancelled && mountedRef.current) {
          setGoogleState('unavailable')
        }
      })

    return () => {
      cancelled = true
    }
  }, [
    resolvedGoogleClientId,
    step,
    handleGoogleCredential,
    googleRetryAttempt,
    isFrameless,
  ])

  const handleRetryGoogleSignIn = () => {
    if (!resolvedGoogleClientId || googleState === 'loading' || authSubmitInFlightRef.current) {
      return
    }
    dismissNotice()
    googleAttemptGuardRef.current?.invalidate()
    resetGoogleIdentityServicesLoader()
    setGoogleState('loading')
    setGoogleRetryAttempt((prev) => prev + 1)
  }

  const sendOtp = async (
    purpose: OtpPurpose,
    options: { isResend?: boolean; targetEmail?: string } = {}
  ): Promise<SendOtpResult> => {
    if (authSubmitInFlightRef.current || resendInFlightRef.current) return { ok: false }
    const targetEmail = normalizeAccountEmail(options.targetEmail ?? normalizedEmail)
    if (!isValidAccountEmail(targetEmail)) {
      const msg = 'Please enter a valid email address.'
      setError(msg)
      return { ok: false, error: msg }
    }

    const inFlight = options.isResend ? resendInFlightRef : authSubmitInFlightRef
    const setBusy = options.isResend ? setResending : setSubmitting
    inFlight.current = true
    setBusy(true)
    setError(null)

    try {
      const receipt = await requestAccountOtp({
        email: targetEmail,
        purpose,
      })
      if (!mountedRef.current) return { ok: false }
      const cooldown = receipt.cooldown_seconds || 60
      const now = Date.now()
      setNowTickMs(now)
      setOtpState((prev) => recordOtpSent(prev, targetEmail, purpose, cooldown, now))
      if (purpose === 'password_reset') {
        setInfoBanner(
          'If an account exists for this email, we sent a 6-digit reset code.'
        )
      } else {
        setInfoBanner(
          `We sent a 6-digit verification code to ${targetEmail}.`
        )
      }
      return { ok: true, retryAfterSeconds: cooldown }
    } catch (err) {
      if (!mountedRef.current) return { ok: false }
      const errMsg = describeAccountError(err)
      if (err instanceof StoreApiError && err.status === 429) {
        const retryAfter =
          typeof err.retryAfterSeconds === 'number' && err.retryAfterSeconds > 0
            ? err.retryAfterSeconds
            : 60
        const now = Date.now()
        setNowTickMs(now)
        setOtpState((prev) =>
          recordOtpRateLimited(prev, targetEmail, purpose, retryAfter, now)
        )
        setInfoBanner(null)
        setError(errMsg)
        return {
          ok: false,
          rateLimited: true,
          retryAfterSeconds: retryAfter,
          error: errMsg,
        }
      }
      setError(errMsg)
      return { ok: false, error: errMsg }
    } finally {
      inFlight.current = false
      if (mountedRef.current) setBusy(false)
    }
  }

  const requireValidEmailForStepSwitch = (): boolean => {
    if (!isValidAccountEmail(normalizedEmail)) {
      setError('Please enter a valid email address first.')
      if (typeof document !== 'undefined') {
        document.getElementById('account-email')?.focus()
      }
      return false
    }
    setEmail(normalizedEmail)
    return true
  }

  const handleContinueEmail = async (e: FormEvent) => {
    e.preventDefault()
    if (submitting || authSubmitInFlightRef.current || resending || googleSubmitting) return
    dismissNotice()
    if (!requireValidEmailForStepSwitch()) return

    const now = Date.now()
    setNowTickMs(now)
    const nextAction = resolveContinueEmailOtpAction(otpState, normalizedEmail, now)
    if (nextAction.action === 'rate_limited') {
      setInfoBanner(null)
      setError(nextAction.errorMessage)
      return
    }
    if (nextAction.action === 'resume_sent_otp') {
      setError(null)
      setInfoBanner(nextAction.infoMessage)
      setOtpCode('')
      setStep('otp')
      return
    }

    const res = await sendOtp('login')
    if (!mountedRef.current || authSubmitInFlightRef.current) return
    if (res.ok) {
      setOtpCode('')
      setStep('otp')
    }
  }

  const handleDirectPasswordFromEmail = () => {
    if (submitting || authSubmitInFlightRef.current || googleSubmitting) return
    dismissNotice()
    if (!requireValidEmailForStepSwitch()) return
    setError(null)
    setInfoBanner(null)
    setPassword('')
    setStep('password')
  }

  const handleDirectCodeFromEmail = () => {
    if (submitting || authSubmitInFlightRef.current || googleSubmitting) return
    dismissNotice()
    if (!requireValidEmailForStepSwitch()) return
    setError(null)
    setInfoBanner(
      loginOtpStatus.hasSent
        ? `Enter the 6-digit verification code sent to ${normalizedEmail}.`
        : `Enter the 6-digit verification code for ${normalizedEmail}.`
    )
    setOtpCode('')
    setStep('otp')
  }

  const handleVerifyOtp = async (e: FormEvent) => {
    e.preventDefault()
    if (submitting || authSubmitInFlightRef.current || googleSubmitting) return
    const cleanCode = normalizeOtpCode(otpCode)
    if (cleanCode.length !== 6) {
      setError('Please enter the complete 6-digit verification code.')
      return
    }
    authSubmitInFlightRef.current = true
    setSubmitting(true)
    setError(null)
    try {
      const res = await verifyAccountOtp({
        email: normalizedEmail,
        code: cleanCode,
      })
      if (!mountedRef.current) return
      onAuthenticated(res.customer)
    } catch (err) {
      if (!mountedRef.current) return
      setError(describeAccountError(err))
    } finally {
      authSubmitInFlightRef.current = false
      if (mountedRef.current) {
        setSubmitting(false)
      }
    }
  }

  const handleGoogleVerifySubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (
      submitting ||
      authSubmitInFlightRef.current ||
      !pendingGoogleIdToken ||
      !pendingGoogleChallengeToken
    ) return
    const cleanCode = normalizeOtpCode(otpCode)
    if (cleanCode.length !== 6) {
      setError('Please enter the 6-digit verification code sent to your email.')
      return
    }
    const guard = googleAttemptGuardRef.current
    const ticket = guard?.beginVerifySubmit(pendingGoogleChallengeToken)
    if (!ticket) return
    authSubmitInFlightRef.current = true
    setSubmitting(true)
    setError(null)
    try {
      const outcome = await submitGoogleCredentialWithChallenge({
        idToken: pendingGoogleIdToken,
        challengeToken: ticket.challengeToken,
        code: cleanCode,
      })
      applyGoogleSubmissionOutcome('verify', ticket.attemptId, outcome)
    } finally {
      authSubmitInFlightRef.current = false
      guard?.finishAttempt(ticket.attemptId)
      if (mountedRef.current && guard?.isCurrentAttempt(ticket.attemptId)) {
        setSubmitting(false)
      }
    }
  }

  const handlePasswordLogin = async (e: FormEvent) => {
    e.preventDefault()
    if (submitting || authSubmitInFlightRef.current || googleSubmitting) return
    if (!password) {
      setError('Please enter your password.')
      return
    }
    authSubmitInFlightRef.current = true
    setSubmitting(true)
    setError(null)
    try {
      const res = await loginWithAccountPassword({
        email: normalizedEmail,
        password,
      })
      if (!mountedRef.current) return
      onAuthenticated(res.customer)
    } catch (err) {
      if (!mountedRef.current) return
      setError(describeAccountError(err))
    } finally {
      authSubmitInFlightRef.current = false
      if (mountedRef.current) {
        setSubmitting(false)
      }
    }
  }

  const handlePasswordReset = async (e: FormEvent) => {
    e.preventDefault()
    if (submitting || authSubmitInFlightRef.current || googleSubmitting) return
    if (!isValidAccountEmail(normalizedEmail)) {
      setError('Please enter a valid email address.')
      return
    }
    const cleanCode = normalizeOtpCode(otpCode)
    if (cleanCode.length !== 6) {
      setError('Please enter the 6-digit reset code sent to your email.')
      return
    }
    const pwCheck = validateAccountPassword(newPassword)
    if (!pwCheck.valid) {
      setError(pwCheck.message || 'Please choose a stronger password.')
      return
    }
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match.')
      return
    }
    authSubmitInFlightRef.current = true
    setSubmitting(true)
    setError(null)
    try {
      const res = await resetAccountPassword({
        email: normalizedEmail,
        code: cleanCode,
        new_password: newPassword,
      })
      if (!mountedRef.current) return
      onAuthenticated(res.customer)
    } catch (err) {
      if (!mountedRef.current) return
      setError(describeAccountError(err))
    } finally {
      authSubmitInFlightRef.current = false
      if (mountedRef.current) {
        setSubmitting(false)
      }
    }
  }

  const handleSwitchToReset = () => {
    if (submitting || authSubmitInFlightRef.current || resending || googleSubmitting) return
    dismissNotice()
    if (!requireValidEmailForStepSwitch()) return

    const now = Date.now()
    setNowTickMs(now)
    const banner = resolveSwitchToResetBanner(otpState, normalizedEmail, now)
    setResetEmailEditable(false)
    setOtpCode('')
    setNewPassword('')
    setConfirmPassword('')
    setError(banner.error)
    setInfoBanner(banner.infoBanner)
    setStep('reset')
  }

  const handleSwitchToOtp = async () => {
    if (submitting || authSubmitInFlightRef.current || resending || googleSubmitting) return
    if (!requireValidEmailForStepSwitch()) return

    setError(null)
    setInfoBanner(null)

    const now = Date.now()
    setNowTickMs(now)
    const nextAction = resolveSwitchToOtpAction(otpState, normalizedEmail, now)
    if (nextAction.action === 'show_rate_limited_otp') {
      setError(nextAction.errorMessage)
      setInfoBanner(null)
      setStep('otp')
      return
    }
    if (nextAction.action === 'show_sent_otp') {
      setError(null)
      setInfoBanner(nextAction.infoMessage)
      setStep('otp')
      return
    }

    const res = await sendOtp('login')
    if (!mountedRef.current || authSubmitInFlightRef.current) return
    if (res.ok) {
      setOtpCode('')
      setStep('otp')
    }
  }

  const resetCardToEmailStep = () => {
    googleAttemptGuardRef.current?.invalidate()
    setGoogleSubmitting(false)
    setStep('email')
    setResetEmailEditable(false)
    setPendingGoogleIdToken(null)
    setPendingGoogleChallengeToken(null)
    setPendingGoogleEmail(null)
    setOtpCode('')
    setPassword('')
    setNewPassword('')
    setConfirmPassword('')
    setError(null)
    setInfoBanner(null)
  }

  const handleChangeEmail = () => {
    if (submitting || authSubmitInFlightRef.current || googleSubmitting) return
    resetCardToEmailStep()
  }

  const handleOtpPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text')
    const digits = normalizeOtpCode(pasted)
    if (digits) {
      e.preventDefault()
      setOtpCode(digits)
    }
  }

  const showNotice = shouldDisplayAuthCardNotice({
    step,
    notice,
    dismissed: noticeDismissed,
  })

  const inputHeightClass = isFrameless ? 'h-12 rounded-xl px-4' : ''
  const primaryCtaClass = isFrameless
    ? 'h-12 rounded-full bg-[#0D0D0D] hover:bg-[#262626] text-[15px] py-0'
    : 'bg-[#0D0D0D] hover:bg-[#262626]'

  const authContent = (
    <>
      <div className="text-center space-y-2">
        {!isFrameless ? (
          <p className="text-[11px] font-semibold tracking-[0.22em] uppercase text-[#C9A96E]">
            365D4U · Private Client Atelier
          </p>
        ) : null}
        <h1
          className={
            isFrameless
              ? 'm-0 text-[24px] sm:text-[28px] font-semibold tracking-[-0.02em] text-[#0D0D0D] leading-[1.18]'
              : 'font-serif-luxury text-2xl sm:text-[28px] font-semibold text-[#0D0D0D] leading-tight'
          }
        >
          {step === 'email'
            ? title
            : step === 'otp'
              ? 'Enter your 6-digit code'
              : step === 'password'
                ? 'Sign in with password'
                : step === 'google_verify'
                  ? 'Verify email to link Google'
                  : 'Reset your password'}
        </h1>
        <p
          className={
            isFrameless
              ? 'm-0 text-[13.5px] sm:text-[14px] text-[#595959] leading-relaxed'
              : 'text-xs sm:text-sm text-[#595959] leading-relaxed'
          }
        >
          {step === 'email'
            ? subtitle
            : step === 'otp'
              ? 'Check your inbox for a one-time sign-in code. Codes expire in 10 minutes.'
              : step === 'password'
                ? 'Enter the password associated with your 365D4U account.'
                : step === 'google_verify'
                  ? 'Confirm ownership of your email with a one-time 6-digit code to finish linking your Google sign-in.'
                  : 'Enter your 6-digit reset code and choose a new password. All other devices will be signed out.'}
        </p>
      </div>

      {showNotice && notice ? (
        <div data-testid="auth-notice" data-notice-variant={noticeVariant}>
          <Alert variant={noticeVariant}>{notice}</Alert>
        </div>
      ) : null}
      {infoBanner ? <Alert variant="info">{infoBanner}</Alert> : null}
      {error ? <Alert variant="danger">{error}</Alert> : null}

      {step !== 'email' &&
      step !== 'google_verify' &&
      !(step === 'reset' && resetEmailEditable) ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E5E5E5] bg-[#F7F7F7] px-3.5 py-2.5 text-xs">
          <span className="truncate font-medium text-[#0D0D0D]">
            {normalizedEmail}
          </span>
          <button
            type="button"
            disabled={submitting || googleSubmitting}
            onClick={handleChangeEmail}
            className="shrink-0 font-medium text-[#595959] underline underline-offset-4 hover:text-[#0D0D0D] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
          >
            Change
          </button>
        </div>
      ) : null}

      {/* STEP 1: Email-First Entry with direct fallback links to password or existing code */}
      {step === 'email' ? (
        <div className="space-y-5">
          {existingOrderHint ? (
            <div
              data-testid="existing-order-hint"
              className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-2.5 text-xs leading-relaxed text-[#3D3933]"
            >
              {existingOrderHint}
            </div>
          ) : null}

          {resolvedGoogleClientId ? (
            <>
              <div className={googleState === 'ready' ? 'space-y-4' : 'hidden'}>
                <div className="flex flex-col items-center">
                  <div
                    ref={googleContainerRef}
                    data-testid="google-gis-container"
                    aria-disabled={googleSubmitting}
                    onClick={googleSubmitting ? undefined : dismissNotice}
                    className={`w-full flex justify-center min-h-[44px] ${
                      googleSubmitting ? 'pointer-events-none opacity-55' : ''
                    }`}
                  />
                  {googleSubmitting ? (
                    <p className="mt-2 text-xs text-[#595959]">
                      Signing in with Google…
                    </p>
                  ) : null}
                </div>
                <div className="relative flex items-center">
                  <div className="flex-1 border-t border-[#E5E5E5]" />
                  <span className="px-3 text-[11px] font-medium uppercase tracking-[0.14em] text-[#737373]">
                    OR
                  </span>
                  <div className="flex-1 border-t border-[#E5E5E5]" />
                </div>
              </div>

              {googleState === 'unavailable' ? (
                <div
                  role="status"
                  data-testid="google-gis-fallback"
                  className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-4 py-3.5 space-y-2.5"
                >
                  <p className="m-0 text-xs text-[#4A463F] leading-relaxed">
                    Google Sign-In couldn&apos;t load in this browser (it may
                    be blocked by a privacy extension). You can retry or
                    continue with email below.
                  </p>
                  <div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-testid="google-gis-retry-button"
                      onClick={handleRetryGoogleSignIn}
                      className="border-[#D4CFC7] bg-white text-[#0D0D0D] hover:bg-[#F1EFEA]"
                    >
                      Retry Google Sign-In
                    </Button>
                  </div>
                </div>
              ) : null}
            </>
          ) : null}

          <form onSubmit={handleContinueEmail} className="space-y-4">
            <Input
              id="account-email"
              label="Email address"
              type="email"
              required
              autoComplete="email"
              autoFocus={!compact}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              disabled={submitting || googleSubmitting}
              className={inputHeightClass}
            />

            <Button
              type="submit"
              variant="primary"
              size="lg"
              fullWidth
              loading={submitting}
              disabled={googleSubmitting}
              className={primaryCtaClass}
            >
              {submitting ? 'Sending code…' : 'Continue'}
            </Button>
          </form>

          <div
            className={
              isFrameless
                ? 'pt-0.5 flex flex-wrap items-center justify-center gap-x-1.5 sm:gap-x-2.5 gap-y-2 text-[11px] sm:text-[12px]'
                : 'pt-3 border-t border-[#E5E5E5] flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs'
            }
          >
            <button
              type="button"
              disabled={submitting || googleSubmitting}
              onClick={handleDirectPasswordFromEmail}
              className="whitespace-nowrap font-medium text-[#595959] hover:text-[#0D0D0D] underline underline-offset-4 disabled:opacity-45 cursor-pointer"
            >
              Sign in with password
            </button>
            <span className="text-[#D4D4D4]" aria-hidden="true">
              ·
            </span>
            <button
              type="button"
              disabled={submitting || googleSubmitting}
              onClick={handleDirectCodeFromEmail}
              className="whitespace-nowrap font-medium text-[#595959] hover:text-[#0D0D0D] underline underline-offset-4 disabled:opacity-45 cursor-pointer"
            >
              Already have a code?
            </button>
            <span className="text-[#D4D4D4]" aria-hidden="true">
              ·
            </span>
            <button
              type="button"
              disabled={submitting || googleSubmitting}
              onClick={handleSwitchToReset}
              className="whitespace-nowrap text-[#737373] hover:text-[#0D0D0D] underline underline-offset-4 disabled:opacity-45 cursor-pointer"
            >
              Forgot password?
            </button>
          </div>
        </div>
      ) : null}

      {/* STEP 2A: 6-Digit Email OTP */}
      {step === 'otp' ? (
        <form onSubmit={handleVerifyOtp} className="space-y-4">
          <Input
            id="account-otp"
            label="6-digit verification code"
            type="text"
            inputMode="numeric"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            autoComplete="one-time-code"
            autoFocus
            value={otpCode}
            onPaste={handleOtpPaste}
            onChange={(e) => setOtpCode(normalizeOtpCode(e.target.value))}
            placeholder="000000"
            disabled={submitting}
            className="text-center font-mono text-xl tracking-[0.38em] py-3"
          />

          <Button
            type="submit"
            variant="primary"
            size="lg"
            fullWidth
            loading={submitting}
            disabled={otpCode.length !== 6}
            className={primaryCtaClass}
          >
            {submitting ? 'Verifying…' : 'Verify & Continue'}
          </Button>

          <div className="flex items-center justify-between text-xs pt-1">
            <span className="text-[#737373]">
              {loginOtpStatus.hasSent ? "Didn't receive a code?" : 'Need a verification code?'}
            </span>
            {loginOtpStatus.rateLimitSeconds > 0 ? (
              <span className="text-[#595959] tabular-nums">
                Try again in {loginOtpStatus.rateLimitSeconds}s
              </span>
            ) : loginOtpStatus.sentCooldownSeconds > 0 ? (
              <span className="text-[#595959] tabular-nums">
                Resend in {loginOtpStatus.sentCooldownSeconds}s
              </span>
            ) : (
              <button
                type="button"
                disabled={resending || submitting}
                onClick={() => void sendOtp('login', { isResend: true })}
                className="font-medium text-[#0D0D0D] underline underline-offset-4 hover:opacity-75 disabled:opacity-45 cursor-pointer"
              >
                {resending
                  ? 'Sending…'
                  : loginOtpStatus.hasSent
                    ? 'Resend code'
                    : 'Send code'}
              </button>
            )}
          </div>

          <div className="pt-4 border-t border-[#E5E5E5] flex flex-col sm:flex-row items-center justify-between gap-2 text-xs">
            <button
              type="button"
              disabled={submitting || googleSubmitting}
              onClick={() => {
                if (submitting || authSubmitInFlightRef.current || googleSubmitting) return
                setError(null)
                setInfoBanner(null)
                setPassword('')
                setStep('password')
              }}
              className="font-medium text-[#595959] hover:text-[#0D0D0D] underline underline-offset-4 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
            >
              Sign in with password instead
            </button>
            <button
              type="button"
              disabled={submitting || resending || googleSubmitting}
              onClick={handleSwitchToReset}
              className="text-[#737373] hover:text-[#0D0D0D] underline underline-offset-4 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
            >
              Forgot password?
            </button>
          </div>
        </form>
      ) : null}

      {/* STEP 2B: Password Sign-In */}
      {step === 'password' ? (
        <form onSubmit={handlePasswordLogin} className="space-y-4">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="account-password"
                className="block text-xs font-medium text-[#111111]"
              >
                Password
              </label>
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="text-[11px] font-medium text-[#595959] hover:text-[#0D0D0D] cursor-pointer"
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
            <Input
              id="account-password"
              type={showPassword ? 'text' : 'password'}
              required
              autoComplete="current-password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
              disabled={submitting}
              className={inputHeightClass}
            />
          </div>

          <Button
            type="submit"
            variant="primary"
            size="lg"
            fullWidth
            loading={submitting}
            className={primaryCtaClass}
          >
            {submitting ? 'Signing in…' : 'Sign in'}
          </Button>

          <div className="pt-4 border-t border-[#E5E5E5] flex flex-col sm:flex-row items-center justify-between gap-2 text-xs">
            <button
              type="button"
              disabled={submitting || resending || googleSubmitting}
              onClick={() => void handleSwitchToOtp()}
              className="font-medium text-[#595959] hover:text-[#0D0D0D] underline underline-offset-4 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
            >
              Use a 6-digit email code instead
            </button>
            <button
              type="button"
              disabled={submitting || resending || googleSubmitting}
              onClick={handleSwitchToReset}
              className="text-[#737373] hover:text-[#0D0D0D] underline underline-offset-4 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
            >
              Forgot password?
            </button>
          </div>
        </form>
      ) : null}

      {/* STEP 2C: Password Reset with 6-Digit Code */}
      {step === 'reset' ? (
        <form onSubmit={handlePasswordReset} className="space-y-4">
          {resetEmailEditable ? (
            <Input
              id="reset-email"
              label="Email address"
              type="email"
              required
              autoComplete="email"
              autoFocus={!compact}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              disabled={submitting || resending}
              className={inputHeightClass}
            />
          ) : null}

          <div className="rounded-xl border border-[#E5E5E5] bg-[#F7F7F7] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs text-[#595959] leading-relaxed">
              {hasSentResetCode
                ? 'Need another 6-digit reset code?'
                : 'Need a 6-digit reset code emailed to you?'}
            </p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={resending}
              disabled={resetOtpStatus.waitSeconds > 0 || submitting}
              onClick={() =>
                void sendOtp('password_reset', { isResend: true })
              }
              className="shrink-0"
            >
              {resetOtpStatus.rateLimitSeconds > 0
                ? `Try again in ${resetOtpStatus.rateLimitSeconds}s`
                : resetOtpStatus.sentCooldownSeconds > 0
                  ? `Resend in ${resetOtpStatus.sentCooldownSeconds}s`
                  : resending
                    ? 'Sending…'
                    : hasSentResetCode
                      ? 'Resend reset code'
                      : 'Send reset code'}
            </Button>
          </div>

          <Input
            id="reset-otp"
            label="6-digit reset code"
            type="text"
            inputMode="numeric"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            autoComplete="one-time-code"
            autoFocus={!resetEmailEditable}
            value={otpCode}
            onPaste={handleOtpPaste}
            onChange={(e) => setOtpCode(normalizeOtpCode(e.target.value))}
            placeholder="000000"
            disabled={submitting}
            className="text-center font-mono text-lg tracking-[0.34em] py-2.5"
          />

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="reset-new-password"
                className="block text-xs font-medium text-[#111111]"
              >
                New password
              </label>
              <button
                type="button"
                onClick={() => setShowNewPassword((prev) => !prev)}
                className="text-[11px] font-medium text-[#595959] hover:text-[#0D0D0D] cursor-pointer"
              >
                {showNewPassword ? 'Hide' : 'Show'}
              </button>
            </div>
            <Input
              id="reset-new-password"
              type={showNewPassword ? 'text' : 'password'}
              required
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="At least 8 characters with letters & numbers"
              disabled={submitting}
              className={inputHeightClass}
            />
            <PasswordRequirementsChecklist password={newPassword} />
          </div>

          <Input
            id="reset-confirm-password"
            label="Confirm new password"
            type={showNewPassword ? 'text' : 'password'}
            required
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="Re-enter your new password"
            disabled={submitting}
            className={inputHeightClass}
          />

          <Button
            type="submit"
            variant="primary"
            size="lg"
            fullWidth
            loading={submitting}
            className={primaryCtaClass}
          >
            {submitting ? 'Updating password…' : 'Reset Password & Sign In'}
          </Button>

          <div className="pt-4 border-t border-[#E5E5E5] flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs">
            <button
              type="button"
              disabled={submitting || googleSubmitting}
              onClick={handleChangeEmail}
              className="font-medium text-[#595959] hover:text-[#0D0D0D] underline underline-offset-4 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
            >
              Back to sign in
            </button>
            <span className="text-[#D4D4D4]" aria-hidden="true">
              ·
            </span>
            <button
              type="button"
              disabled={submitting || resending || googleSubmitting}
              onClick={() => void handleSwitchToOtp()}
              className="font-medium text-[#595959] hover:text-[#0D0D0D] underline underline-offset-4 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
            >
              Use a 6-digit sign-in code instead
            </button>
          </div>
        </form>
      ) : null}

      {/* STEP 2D: Google First-Time Link Email Ownership Verification (409) */}
      {step === 'google_verify' ? (
        <form onSubmit={handleGoogleVerifySubmit} className="space-y-4">
          <div
            data-testid="google-verify-locked-email"
            className="space-y-1.5"
          >
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="google-verify-email"
                className="block text-xs font-medium text-[#111111]"
              >
                Google account email
              </label>
              <span className="text-[11px] font-medium text-[#737373]">
                Locked to Google sign-in
              </span>
            </div>
            <Input
              id="google-verify-email"
              type="email"
              readOnly
              aria-readonly="true"
              value={googleVerifyEmail}
              placeholder="Email associated with your Google account"
              hint="Verification codes can only be sent to the email signed in with Google."
              className="bg-[#F7F6F3] border-[#E5E2DC] text-[#595959] cursor-default focus:border-[#E5E2DC] focus:ring-0"
            />
          </div>

          <div className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs text-[#595959]">
              Send a 6-digit login code to verify this mailbox before linking Google.
            </p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={resending}
              disabled={
                !googleVerifyEmail ||
                googleVerifyOtpStatus.waitSeconds > 0 ||
                submitting
              }
              onClick={() =>
                void sendOtp('login', {
                  isResend: true,
                  targetEmail: googleVerifyEmail,
                })
              }
              className="shrink-0"
            >
              {googleVerifyOtpStatus.rateLimitSeconds > 0
                ? `Try again in ${googleVerifyOtpStatus.rateLimitSeconds}s`
                : googleVerifyOtpStatus.sentCooldownSeconds > 0
                  ? `Resend in ${googleVerifyOtpStatus.sentCooldownSeconds}s`
                  : googleVerifyOtpStatus.hasSent
                    ? 'Resend 6-digit code'
                    : 'Send 6-digit code'}
            </Button>
          </div>

          <Input
            id="google-verify-otp"
            label="6-digit verification code"
            type="text"
            inputMode="numeric"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            autoComplete="one-time-code"
            autoFocus
            value={otpCode}
            onPaste={handleOtpPaste}
            onChange={(e) => setOtpCode(normalizeOtpCode(e.target.value))}
            placeholder="000000"
            disabled={submitting}
            className="text-center font-mono text-xl tracking-[0.38em] py-3"
          />

          <Button
            type="submit"
            variant="primary"
            size="lg"
            fullWidth
            loading={submitting}
            disabled={
              otpCode.length !== 6 ||
              !pendingGoogleIdToken ||
              !pendingGoogleChallengeToken
            }
            className={primaryCtaClass}
          >
            {submitting ? 'Linking Google…' : 'Verify & Link Google Account'}
          </Button>

          <div className="pt-4 border-t border-[#E5E5E5] flex items-center justify-center text-xs">
            <button
              type="button"
              data-testid="google-verify-cancel"
              disabled={submitting}
              onClick={handleChangeEmail}
              className="font-medium text-[#595959] hover:text-[#0D0D0D] underline underline-offset-4 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
            >
              Use a different sign-in method
            </button>
          </div>
        </form>
      ) : null}

      {!isFrameless ? (
        <div
          data-testid="login-trust-strip"
          className="mt-6 border-t border-[#ece9e2] pt-5 text-center space-y-1.5 text-[12px] text-[#737373]"
        >
          <p className="m-0 leading-relaxed">
            Need assistance? Contact{' '}
            <TrackedContactLink placement="login_help"
              href={SITE_CONTACT_CONFIG.email.href}
              className="font-medium text-[#111] hover:underline underline-offset-2 whitespace-nowrap"
            >
              {SITE_CONTACT_CONFIG.email.displayValue}
            </TrackedContactLink>
          </p>
          <p className="m-0 leading-relaxed">
            By continuing, you agree to our{' '}
            <Link
              href="/terms-conditions"
              className="font-medium text-[#111] hover:underline underline-offset-2"
            >
              Terms
            </Link>{' '}
            and{' '}
            <Link
              href="/privacy-policy"
              className="font-medium text-[#111] hover:underline underline-offset-2"
            >
              Privacy Policy
            </Link>
            .
          </p>
        </div>
      ) : null}
    </>
  )

  if (isFrameless) {
    return (
      <div
        ref={formColumnRef}
        data-auth-variant="frameless"
        className="mx-auto w-full max-w-[400px] space-y-6"
      >
        {authContent}
      </div>
    )
  }

  return (
    <div
      ref={formColumnRef}
      data-auth-variant="card"
      className={
        compact ? 'w-full space-y-4' : 'mx-auto w-full max-w-[440px] space-y-5'
      }
    >
      <Card
        padding={compact ? 'md' : 'lg'}
        className="space-y-6 border-[#E5E5E5] shadow-[0_1px_2px_rgba(13,13,13,0.03)]"
      >
        {authContent}
      </Card>
    </div>
  )
}
