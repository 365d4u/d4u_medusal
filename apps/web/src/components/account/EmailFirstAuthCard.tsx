'use client'

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
} from 'react'
import {
  describeAccountError,
  isValidAccountEmail,
  loginWithAccountPassword,
  loginWithGoogleIdToken,
  normalizeAccountEmail,
  normalizeOtpCode,
  requestAccountOtp,
  resetAccountPassword,
  validateAccountPassword,
  verifyAccountOtp,
  type AccountCustomerProfile,
} from '@/lib/account-api'
import { StoreApiError } from '@/lib/store-api'
import { Alert } from '@/components/ui/Alert'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Input } from '@/components/ui/Input'
import { PasswordRequirementsChecklist } from './PasswordRequirementsChecklist'

type AuthStep = 'email' | 'otp' | 'password' | 'reset'

interface GoogleCredentialResponse {
  credential?: string
}

interface GoogleAccountsId {
  initialize: (config: {
    client_id: string
    callback: (response: GoogleCredentialResponse) => void
    auto_select?: boolean
    cancel_on_tap_outside?: boolean
  }) => void
  renderButton: (
    parent: HTMLElement,
    options: Record<string, unknown>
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
  title?: string
  subtitle?: string
  compact?: boolean
}

const GOOGLE_CLIENT_ID =
  process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID?.trim() || ''

export function EmailFirstAuthCard({
  onAuthenticated,
  notice,
  title = 'Sign in or create an account',
  subtitle = 'Enter your email address to receive a one-time 6-digit verification code—no password required.',
  compact = false,
}: EmailFirstAuthCardProps) {
  const [step, setStep] = useState<AuthStep>('email')
  const [email, setEmail] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showNewPassword, setShowNewPassword] = useState(false)

  const [cooldownSeconds, setCooldownSeconds] = useState(0)
  const [infoBanner, setInfoBanner] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [resending, setResending] = useState(false)
  const [googleReady, setGoogleReady] = useState(false)
  const [googleSubmitting, setGoogleSubmitting] = useState(false)

  const mountedRef = useRef(true)
  const googleContainerRef = useRef<HTMLDivElement | null>(null)
  const onAuthenticatedRef = useRef(onAuthenticated)
  onAuthenticatedRef.current = onAuthenticated

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (cooldownSeconds <= 0) return
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [cooldownSeconds])

  const handleGoogleCredential = useCallback(async (credential: string) => {
    if (!credential.trim()) return
    setGoogleSubmitting(true)
    setError(null)
    setInfoBanner(null)
    try {
      const res = await loginWithGoogleIdToken({ id_token: credential })
      if (!mountedRef.current) return
      onAuthenticatedRef.current(res.customer)
    } catch (err) {
      if (!mountedRef.current) return
      setError(describeAccountError(err))
    } finally {
      if (mountedRef.current) {
        setGoogleSubmitting(false)
      }
    }
  }, [])

  // Lazily load official Google Identity Services ONLY when NEXT_PUBLIC_GOOGLE_CLIENT_ID is set.
  useEffect(() => {
    if (!GOOGLE_CLIENT_ID || step !== 'email') {
      return
    }
    let cancelled = false

    const renderGoogleButton = () => {
      if (cancelled || !mountedRef.current) return
      const gsi = window.google?.accounts?.id
      const container = googleContainerRef.current
      if (!gsi || !container) return
      try {
        container.innerHTML = ''
        gsi.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: (resp) => {
            if (resp.credential) {
              void handleGoogleCredential(resp.credential)
            }
          },
          auto_select: false,
          cancel_on_tap_outside: true,
        })
        gsi.renderButton(container, {
          type: 'standard',
          theme: 'outline',
          size: 'large',
          shape: 'pill',
          text: 'continue_with',
          width: Math.min(376, container.clientWidth || 360),
        })
        setGoogleReady(true)
      } catch {
        setGoogleReady(false)
      }
    }

    if (window.google?.accounts?.id) {
      renderGoogleButton()
      return () => {
        cancelled = true
      }
    }

    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[data-d4u-gsi="true"]'
    )
    if (existingScript) {
      existingScript.addEventListener('load', renderGoogleButton)
      return () => {
        cancelled = true
        existingScript.removeEventListener('load', renderGoogleButton)
      }
    }

    const script = document.createElement('script')
    script.src = 'https://accounts.google.com/gsi/client'
    script.async = true
    script.defer = true
    script.dataset.d4uGsi = 'true'
    script.onload = renderGoogleButton
    script.onerror = () => {
      if (!cancelled && mountedRef.current) {
        setGoogleReady(false)
      }
    }
    document.head.appendChild(script)

    return () => {
      cancelled = true
      script.removeEventListener('load', renderGoogleButton)
    }
  }, [step, handleGoogleCredential])

  const normalizedEmail = normalizeAccountEmail(email)

  const sendOtp = async (
    purpose: 'login' | 'password_reset',
    options: { isResend?: boolean } = {}
  ): Promise<boolean> => {
    if (!isValidAccountEmail(normalizedEmail)) {
      setError('Please enter a valid email address.')
      return false
    }

    if (options.isResend) {
      setResending(true)
    } else {
      setSubmitting(true)
    }
    setError(null)

    try {
      const receipt = await requestAccountOtp({
        email: normalizedEmail,
        purpose,
      })
      if (!mountedRef.current) return false
      setCooldownSeconds(receipt.cooldown_seconds || 60)
      if (purpose === 'password_reset') {
        setInfoBanner(
          'If an account exists for this email, we sent a 6-digit reset code.'
        )
      } else {
        setInfoBanner(
          `We sent a 6-digit verification code to ${normalizedEmail}.`
        )
      }
      return true
    } catch (err) {
      if (!mountedRef.current) return false
      if (
        err instanceof StoreApiError &&
        err.status === 429 &&
        typeof err.retryAfterSeconds === 'number' &&
        err.retryAfterSeconds > 0
      ) {
        setCooldownSeconds(err.retryAfterSeconds)
      }
      setError(describeAccountError(err))
      return false
    } finally {
      if (mountedRef.current) {
        setSubmitting(false)
        setResending(false)
      }
    }
  }

  const handleContinueEmail = async (e: FormEvent) => {
    e.preventDefault()
    if (submitting) return
    setEmail(normalizedEmail)
    const sent = await sendOtp('login')
    if (sent && mountedRef.current) {
      setOtpCode('')
      setStep('otp')
    }
  }

  const handleVerifyOtp = async (e: FormEvent) => {
    e.preventDefault()
    if (submitting) return
    const cleanCode = normalizeOtpCode(otpCode)
    if (cleanCode.length !== 6) {
      setError('Please enter the complete 6-digit verification code.')
      return
    }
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
      if (mountedRef.current) {
        setSubmitting(false)
      }
    }
  }

  const handlePasswordLogin = async (e: FormEvent) => {
    e.preventDefault()
    if (submitting) return
    if (!password) {
      setError('Please enter your password.')
      return
    }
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
      if (mountedRef.current) {
        setSubmitting(false)
      }
    }
  }

  const handlePasswordReset = async (e: FormEvent) => {
    e.preventDefault()
    if (submitting) return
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
      if (mountedRef.current) {
        setSubmitting(false)
      }
    }
  }

  const handleSwitchToReset = async () => {
    if (submitting || resending) return
    setOtpCode('')
    setNewPassword('')
    setConfirmPassword('')
    setError(null)
    setInfoBanner(null)
    const sent = await sendOtp('password_reset')
    if (sent && mountedRef.current) {
      setStep('reset')
    } else if (mountedRef.current && cooldownSeconds > 0) {
      // Allow entering an already-received reset code during active cooldown.
      setInfoBanner(
        'If an account exists for this email, we sent a 6-digit reset code.'
      )
      setStep('reset')
    }
  }

  const handleSwitchToOtp = async () => {
    if (submitting || resending) return
    setOtpCode('')
    setError(null)
    setInfoBanner(null)
    if (cooldownSeconds > 0) {
      setInfoBanner(
        `Enter the 6-digit code sent to ${normalizedEmail}, or wait to request a new one.`
      )
      setStep('otp')
      return
    }
    const sent = await sendOtp('login')
    if (sent && mountedRef.current) {
      setStep('otp')
    }
  }

  const handleChangeEmail = () => {
    setStep('email')
    setOtpCode('')
    setPassword('')
    setNewPassword('')
    setConfirmPassword('')
    setError(null)
    setInfoBanner(null)
  }

  const handleOtpPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text')
    const digits = normalizeOtpCode(pasted)
    if (digits) {
      e.preventDefault()
      setOtpCode(digits)
    }
  }

  return (
    <div
      className={
        compact ? 'w-full space-y-4' : 'mx-auto w-full max-w-[440px] space-y-5'
      }
    >
      <Card
        padding={compact ? 'md' : 'lg'}
        className="space-y-6 border-[#E5E5E5] shadow-[0_1px_2px_rgba(13,13,13,0.03)]"
      >
        <div className="text-center space-y-2">
          <p className="text-[11px] font-semibold tracking-[0.22em] uppercase text-[#C9A96E]">
            365D4U · Private Client Atelier
          </p>
          <h1 className="font-serif-luxury text-2xl sm:text-[28px] font-semibold text-[#0D0D0D] leading-tight">
            {step === 'email'
              ? title
              : step === 'otp'
                ? 'Enter your 6-digit code'
                : step === 'password'
                  ? 'Sign in with password'
                  : 'Reset your password'}
          </h1>
          <p className="text-xs sm:text-sm text-[#595959] leading-relaxed">
            {step === 'email'
              ? subtitle
              : step === 'otp'
                ? 'Check your inbox for a one-time sign-in code. Codes expire in 10 minutes.'
                : step === 'password'
                  ? 'Enter the password associated with your 365D4U account.'
                  : 'Enter your 6-digit reset code and choose a new password. All other devices will be signed out.'}
          </p>
        </div>

        {notice ? <Alert variant="warning">{notice}</Alert> : null}
        {infoBanner ? <Alert variant="info">{infoBanner}</Alert> : null}
        {error ? <Alert variant="danger">{error}</Alert> : null}

        {step !== 'email' ? (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E5E5E5] bg-[#F7F7F7] px-3.5 py-2.5 text-xs">
            <span className="truncate font-medium text-[#0D0D0D]">
              {normalizedEmail}
            </span>
            <button
              type="button"
              onClick={handleChangeEmail}
              className="shrink-0 font-medium text-[#595959] underline underline-offset-4 hover:text-[#0D0D0D] cursor-pointer"
            >
              Change
            </button>
          </div>
        ) : null}

        {/* STEP 1: Email-First Entry (Zero password field!) */}
        {step === 'email' ? (
          <div className="space-y-5">
            {GOOGLE_CLIENT_ID ? (
              <div className={googleReady ? 'space-y-4' : 'hidden'}>
                <div className="flex flex-col items-center">
                  <div
                    ref={googleContainerRef}
                    className="w-full flex justify-center min-h-[42px]"
                  />
                  {googleSubmitting ? (
                    <p className="mt-2 text-xs text-[#595959]">
                      Signing in with Google…
                    </p>
                  ) : null}
                </div>
                <div className="relative flex items-center">
                  <div className="flex-1 border-t border-[#E5E5E5]" />
                  <span className="px-3 text-[11px] uppercase tracking-[0.14em] text-[#737373]">
                    or
                  </span>
                  <div className="flex-1 border-t border-[#E5E5E5]" />
                </div>
              </div>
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
              />

              <Button
                type="submit"
                variant="primary"
                size="lg"
                fullWidth
                loading={submitting}
                disabled={googleSubmitting}
                className="bg-[#0D0D0D] hover:bg-[#262626]"
              >
                {submitting ? 'Sending code…' : 'Continue'}
              </Button>
            </form>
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
              className="bg-[#0D0D0D] hover:bg-[#262626]"
            >
              {submitting ? 'Verifying…' : 'Verify & Continue'}
            </Button>

            <div className="flex items-center justify-between text-xs pt-1">
              <span className="text-[#737373]">Didn&apos;t receive a code?</span>
              {cooldownSeconds > 0 ? (
                <span className="text-[#595959] tabular-nums">
                  Resend in {cooldownSeconds}s
                </span>
              ) : (
                <button
                  type="button"
                  disabled={resending || submitting}
                  onClick={() => void sendOtp('login', { isResend: true })}
                  className="font-medium text-[#0D0D0D] underline underline-offset-4 hover:opacity-75 disabled:opacity-45 cursor-pointer"
                >
                  {resending ? 'Sending…' : 'Resend code'}
                </button>
              )}
            </div>

            <div className="pt-4 border-t border-[#E5E5E5] flex flex-col sm:flex-row items-center justify-between gap-2 text-xs">
              <button
                type="button"
                onClick={() => {
                  setError(null)
                  setInfoBanner(null)
                  setPassword('')
                  setStep('password')
                }}
                className="font-medium text-[#595959] hover:text-[#0D0D0D] underline underline-offset-4 cursor-pointer"
              >
                Sign in with password instead
              </button>
              <button
                type="button"
                onClick={() => void handleSwitchToReset()}
                className="text-[#737373] hover:text-[#0D0D0D] underline underline-offset-4 cursor-pointer"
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
              />
            </div>

            <Button
              type="submit"
              variant="primary"
              size="lg"
              fullWidth
              loading={submitting}
              className="bg-[#0D0D0D] hover:bg-[#262626]"
            >
              {submitting ? 'Signing in…' : 'Sign in'}
            </Button>

            <div className="pt-4 border-t border-[#E5E5E5] flex flex-col sm:flex-row items-center justify-between gap-2 text-xs">
              <button
                type="button"
                onClick={() => void handleSwitchToOtp()}
                className="font-medium text-[#595959] hover:text-[#0D0D0D] underline underline-offset-4 cursor-pointer"
              >
                Use a 6-digit email code instead
              </button>
              <button
                type="button"
                onClick={() => void handleSwitchToReset()}
                className="text-[#737373] hover:text-[#0D0D0D] underline underline-offset-4 cursor-pointer"
              >
                Forgot password?
              </button>
            </div>
          </form>
        ) : null}

        {/* STEP 2C: Password Reset with 6-Digit Code */}
        {step === 'reset' ? (
          <form onSubmit={handlePasswordReset} className="space-y-4">
            <Input
              id="reset-otp"
              label="6-digit reset code"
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
              className="text-center font-mono text-lg tracking-[0.34em] py-2.5"
            />

            <div className="flex items-center justify-between text-xs">
              <span className="text-[#737373]">Need another reset code?</span>
              {cooldownSeconds > 0 ? (
                <span className="text-[#595959] tabular-nums">
                  Resend in {cooldownSeconds}s
                </span>
              ) : (
                <button
                  type="button"
                  disabled={resending || submitting}
                  onClick={() =>
                    void sendOtp('password_reset', { isResend: true })
                  }
                  className="font-medium text-[#0D0D0D] underline underline-offset-4 hover:opacity-75 disabled:opacity-45 cursor-pointer"
                >
                  {resending ? 'Sending…' : 'Resend code'}
                </button>
              )}
            </div>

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
            />

            <Button
              type="submit"
              variant="primary"
              size="lg"
              fullWidth
              loading={submitting}
              className="bg-[#0D0D0D] hover:bg-[#262626]"
            >
              {submitting ? 'Updating password…' : 'Reset Password & Sign In'}
            </Button>

            <div className="pt-4 border-t border-[#E5E5E5] flex items-center justify-center gap-4 text-xs">
              <button
                type="button"
                onClick={() => void handleSwitchToOtp()}
                className="font-medium text-[#595959] hover:text-[#0D0D0D] underline underline-offset-4 cursor-pointer"
              >
                Use a 6-digit sign-in code instead
              </button>
            </div>
          </form>
        ) : null}

        <p className="text-center text-[11px] text-[#737373] leading-relaxed">
          Protected by encrypted HttpOnly session cookies. Need help? Contact{' '}
          <a
            href="mailto:support@custom365d.com"
            className="text-[#0D0D0D] underline underline-offset-2"
          >
            support@custom365d.com
          </a>
          .
        </p>
      </Card>
    </div>
  )
}
