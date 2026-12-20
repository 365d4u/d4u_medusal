'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { AlertCircle, Check, Loader2, ShieldCheck } from 'lucide-react'
import {
  SMS_CONSENT_COPY_VERSION,
  SMS_CONSENT_ERRORS,
  SMS_CONSENT_OPTIONAL_DISCLAIMER,
  SMS_CONSENT_ORDER_SUPPORT_COPY,
  SMS_CONSENT_SUCCESS_WITHOUT_SMS,
  SMS_CONSENT_SUCCESS_WITH_SMS,
  SMS_CONSENT_TERMS_COPY,
  validateSmsConsentSubmission,
} from '@d4u/contracts/sms-consent'

const SMS_CONSENT_ENDPOINT = '/shop/api/sms-consent'
const GENERIC_UNAVAILABLE_MESSAGE =
  'Unable to save your submission. Please try again.'
const DEFAULT_RATE_LIMIT_COOLDOWN_SECONDS = 60

interface FormErrorState {
  code: string
  message: string
}

interface SuccessState {
  smsConsent: boolean
  message: string
  copyVersion: string
}

function parsePositiveSeconds(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^[1-9]\d*$/.test(trimmed)) return null
    const parsed = Number(trimmed)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

function formatCountdown(seconds: number): string {
  if (seconds < 60) {
    return `${seconds}s`
  }
  const minutes = Math.floor(seconds / 60)
  const remainder = seconds % 60
  return remainder > 0 ? `${minutes}m ${remainder}s` : `${minutes}m`
}

function renderTermsCopyWithLinks(copy: string) {
  const termsLabel = 'Terms of Service'
  const privacyLabel = 'Privacy Policy'
  const termsIndex = copy.indexOf(termsLabel)
  const privacyIndex = copy.indexOf(privacyLabel)

  if (termsIndex === -1 || privacyIndex === -1 || termsIndex >= privacyIndex) {
    return copy
  }

  const beforeTerms = copy.slice(0, termsIndex)
  const betweenLinks = copy.slice(termsIndex + termsLabel.length, privacyIndex)
  const afterPrivacy = copy.slice(privacyIndex + privacyLabel.length)

  return (
    <>
      {beforeTerms}
      <a
        href="/terms-conditions#messaging-terms"
        target="_blank"
        rel="noopener noreferrer"
        className="font-medium text-[#0B0B0B] underline decoration-[#B5B0A6] underline-offset-4 hover:decoration-[#0B0B0B] transition-colors"
      >
        {termsLabel}
      </a>
      {betweenLinks}
      <a
        href="/privacy-policy#section-10"
        target="_blank"
        rel="noopener noreferrer"
        className="font-medium text-[#0B0B0B] underline decoration-[#B5B0A6] underline-offset-4 hover:decoration-[#0B0B0B] transition-colors"
      >
        {privacyLabel}
      </a>
      {afterPrivacy}
    </>
  )
}

export function SmsConsentForm() {
  const [isHydrated, setIsHydrated] = useState(false)
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [company, setCompany] = useState('')
  const [smsConsent, setSmsConsent] = useState(false)
  const [termsAccepted, setTermsAccepted] = useState(false)

  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<FormErrorState | null>(null)
  const [cooldownSeconds, setCooldownSeconds] = useState(0)
  const [success, setSuccess] = useState<SuccessState | null>(null)

  const submittingRef = useRef(false)
  const successRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    setIsHydrated(true)
  }, [])

  useEffect(() => {
    if (cooldownSeconds <= 0) {
      setError((prev) => (prev?.code === 'RATE_LIMITED' ? null : prev))
      return
    }
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [cooldownSeconds])

  useEffect(() => {
    if (success && successRef.current) {
      successRef.current.scrollIntoView({ behavior: 'instant', block: 'center' })
      successRef.current.focus({ preventScroll: true })
    }
  }, [success])

  function clearInteractiveError() {
    if (error && error.code !== 'RATE_LIMITED') {
      setError(null)
    }
  }

  function handleReset() {
    setFirstName('')
    setLastName('')
    setPhone('')
    setEmail('')
    setCompany('')
    setSmsConsent(false)
    setTermsAccepted(false)
    setError(null)
    setSuccess(null)
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    if (submittingRef.current || isSubmitting || cooldownSeconds > 0) {
      return
    }

    const payload = {
      first_name: firstName,
      last_name: lastName,
      phone,
      email: email.trim() ? email : null,
      sms_consent: smsConsent,
      terms_accepted: termsAccepted,
      sms_form_version: SMS_CONSENT_COPY_VERSION,
      source_url: '/sms-consent',
      company,
    }

    const validation = validateSmsConsentSubmission(payload)
    if (!validation.ok) {
      setError({ code: validation.code, message: validation.message })
      return
    }

    submittingRef.current = true
    setIsSubmitting(true)
    setError(null)

    try {
      const response = await fetch(SMS_CONSENT_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        cache: 'no-store',
        body: JSON.stringify(payload),
      })

      let data: Record<string, unknown> = {}
      try {
        const parsed: unknown = await response.json()
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          data = parsed as Record<string, unknown>
        }
      } catch {
        data = {}
      }

      if (response.ok && data.ok === true) {
        const savedSmsConsent =
          typeof data.sms_consent === 'boolean' ? data.sms_consent : smsConsent
        const serverMessage =
          typeof data.message === 'string' && data.message.trim().length > 0
            ? data.message.trim()
            : savedSmsConsent
              ? SMS_CONSENT_SUCCESS_WITH_SMS
              : SMS_CONSENT_SUCCESS_WITHOUT_SMS
        const copyVersion =
          typeof data.consent_copy_version === 'string' &&
          data.consent_copy_version.trim().length > 0
            ? data.consent_copy_version.trim()
            : SMS_CONSENT_COPY_VERSION

        setSuccess({
          smsConsent: savedSmsConsent,
          message: serverMessage,
          copyVersion,
        })
        return
      }

      if (response.status === 429) {
        const retrySeconds =
          parsePositiveSeconds(data.retry_after_seconds) ??
          parsePositiveSeconds(response.headers.get('Retry-After')) ??
          DEFAULT_RATE_LIMIT_COOLDOWN_SECONDS
        const message =
          typeof data.message === 'string' && data.message.trim().length > 0
            ? data.message.trim()
            : SMS_CONSENT_ERRORS.RATE_LIMITED

        setCooldownSeconds(retrySeconds)
        setError({ code: 'RATE_LIMITED', message })
        return
      }

      const code =
        typeof data.code === 'string' && data.code.trim().length > 0
          ? data.code.trim()
          : 'SUBMISSION_UNAVAILABLE'
      const message =
        typeof data.message === 'string' && data.message.trim().length > 0
          ? data.message.trim()
          : GENERIC_UNAVAILABLE_MESSAGE

      setError({ code, message })
    } catch {
      setError({
        code: 'SUBMISSION_UNAVAILABLE',
        message: GENERIC_UNAVAILABLE_MESSAGE,
      })
    } finally {
      submittingRef.current = false
      setIsSubmitting(false)
    }
  }

  const isFirstNameInvalid =
    (error?.code === 'MISSING_REQUIRED_FIELDS' && !firstName.trim()) ||
    (error?.code === 'INVALID_BODY' && /[<>]/.test(firstName))
  const isLastNameInvalid =
    (error?.code === 'MISSING_REQUIRED_FIELDS' && !lastName.trim()) ||
    (error?.code === 'INVALID_BODY' && /[<>]/.test(lastName))
  const isPhoneInvalid =
    (error?.code === 'MISSING_REQUIRED_FIELDS' && !phone.trim()) ||
    error?.code === 'INVALID_PHONE'
  const isEmailInvalid = error?.code === 'INVALID_EMAIL'
  const isTermsInvalid = error?.code === 'TERMS_REQUIRED'

  const isButtonDisabled = !isHydrated || isSubmitting || cooldownSeconds > 0

  if (success) {
    return (
      <div
        ref={successRef}
        tabIndex={-1}
        role="status"
        aria-live="polite"
        data-clarity-mask="true"
        data-testid="sms-consent-success"
        className="scroll-mt-[calc(var(--d4u-header-height,105px)+24px)] rounded-xl border border-[#E5E2DC] bg-white p-6 sm:p-8 shadow-[0_1px_2px_rgba(11,11,11,0.03)] focus:outline-none"
      >
        <div className="flex flex-col items-start gap-5">
          <div className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-[#0B0B0B] text-white">
            <Check aria-hidden="true" className="h-5 w-5" />
          </div>

          <div className="space-y-2">
            <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#73706A]">
              Preferences Saved
            </p>
            <h2
              data-testid="sms-consent-success-message"
              className="m-0 text-[22px] sm:text-[24px] font-semibold tracking-[-0.02em] leading-[1.28] text-[#0B0B0B]"
            >
              {success.message}
            </h2>
          </div>

          <div className="w-full rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-4 py-3.5 text-[13px] leading-[1.6] text-[#4A4742]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-[#111111]">
                Order &amp; Customer Support SMS
              </span>
              <span
                data-testid="sms-consent-saved-status"
                className="inline-flex items-center rounded-full border border-[#DCD8D0] bg-white px-3 py-0.5 text-[12px] font-semibold text-[#0B0B0B]"
              >
                {success.smsConsent ? 'Opted in' : 'Not opted in'}
              </span>
            </div>
            <p className="mt-2 mb-0 text-[12px] text-[#66635D]">
              {success.smsConsent
                ? 'You can opt out of SMS messages at any time by replying STOP, or reply HELP for support.'
                : 'No SMS consent was recorded. You can return to this page anytime if you decide to opt in later.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 w-full pt-1">
            <button
              type="button"
              data-testid="sms-consent-reset"
              onClick={handleReset}
              className="inline-flex items-center justify-center rounded-full border border-[#D4D0C8] bg-white px-5 py-2.5 text-[14px] font-medium text-[#111111] transition-colors hover:border-[#0B0B0B] hover:bg-[#F7F6F3] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B0B0B] cursor-pointer"
            >
              Submit another response
            </button>
            <span className="text-[12px] text-[#73706A]">
              Consent policy version {success.copyVersion}
            </span>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div
      data-clarity-mask="true"
      className="rounded-xl border border-[#E5E2DC] bg-white p-6 sm:p-8 shadow-[0_1px_2px_rgba(11,11,11,0.03)]"
    >
      <div className="mb-6 pb-5 border-b border-[#EFECE6] flex flex-col sm:flex-row sm:items-end sm:justify-between gap-2">
        <div>
          <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#73706A]">
            Messaging Preferences
          </p>
          <h2 className="mt-1 mb-0 text-[20px] sm:text-[22px] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
            Your Contact Details
          </h2>
        </div>
        <p className="m-0 text-[12px] text-[#73706A]">
          Fields marked <span className="text-[#B91C1C] font-semibold">*</span> are required
        </p>
      </div>

      <noscript>
        <div
          role="alert"
          data-testid="sms-consent-noscript"
          className="mb-5 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-4 py-3.5 text-[14px] leading-[1.55] text-[#1F1F1F]"
        >
          JavaScript is required to submit your messaging preferences online. Please
          enable JavaScript in your browser or email support@365d4u.com for assistance.
        </div>
      </noscript>

      <form
        method="post"
        action={SMS_CONSENT_ENDPOINT}
        noValidate
        onSubmit={handleSubmit}
        data-hydrated={isHydrated ? 'true' : 'false'}
        data-testid="sms-consent-form"
        className="relative space-y-5"
      >
        {/* Visually hidden honeypot excluded from keyboard tab order and assistive tech */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -m-px h-px w-px overflow-hidden whitespace-nowrap border-0 p-0 [clip:rect(0,0,0,0)]"
        >
          <label htmlFor="sms-consent-company">Company</label>
          <input
            id="sms-consent-company"
            name="company"
            type="text"
            tabIndex={-1}
            autoComplete="off"
            aria-hidden="true"
            maxLength={200}
            value={company}
            onChange={(event) => setCompany(event.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="sms-consent-first-name"
              className="block mb-1.5 text-[13px] font-medium text-[#111111]"
            >
              First name <span aria-hidden="true" className="text-[#B91C1C]">*</span>
            </label>
            <input
              id="sms-consent-first-name"
              name="first_name"
              type="text"
              maxLength={100}
              autoComplete="given-name"
              placeholder="First name"
              required
              aria-required="true"
              aria-invalid={isFirstNameInvalid || undefined}
              aria-describedby={isFirstNameInvalid ? 'sms-consent-error-banner' : undefined}
              value={firstName}
              onChange={(event) => {
                setFirstName(event.target.value)
                clearInteractiveError()
              }}
              className={`w-full rounded-lg border bg-white px-3.5 py-2.5 text-[15px] leading-[1.4] text-[#111111] placeholder:text-[#9A958E] transition-colors focus:outline-none ${
                isFirstNameInvalid
                  ? 'border-[#B91C1C] focus:border-[#B91C1C] focus:ring-2 focus:ring-[#B91C1C]/15'
                  : 'border-[#D8D4CC] hover:border-[#B5B0A6] focus:border-[#0B0B0B] focus:ring-2 focus:ring-[#0B0B0B]/10'
              }`}
            />
          </div>

          <div>
            <label
              htmlFor="sms-consent-last-name"
              className="block mb-1.5 text-[13px] font-medium text-[#111111]"
            >
              Last name <span aria-hidden="true" className="text-[#B91C1C]">*</span>
            </label>
            <input
              id="sms-consent-last-name"
              name="last_name"
              type="text"
              maxLength={100}
              autoComplete="family-name"
              placeholder="Last name"
              required
              aria-required="true"
              aria-invalid={isLastNameInvalid || undefined}
              aria-describedby={isLastNameInvalid ? 'sms-consent-error-banner' : undefined}
              value={lastName}
              onChange={(event) => {
                setLastName(event.target.value)
                clearInteractiveError()
              }}
              className={`w-full rounded-lg border bg-white px-3.5 py-2.5 text-[15px] leading-[1.4] text-[#111111] placeholder:text-[#9A958E] transition-colors focus:outline-none ${
                isLastNameInvalid
                  ? 'border-[#B91C1C] focus:border-[#B91C1C] focus:ring-2 focus:ring-[#B91C1C]/15'
                  : 'border-[#D8D4CC] hover:border-[#B5B0A6] focus:border-[#0B0B0B] focus:ring-2 focus:ring-[#0B0B0B]/10'
              }`}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="sms-consent-phone"
              className="block mb-1.5 text-[13px] font-medium text-[#111111]"
            >
              Phone number <span aria-hidden="true" className="text-[#B91C1C]">*</span>
            </label>
            <input
              id="sms-consent-phone"
              name="phone"
              type="tel"
              inputMode="tel"
              maxLength={32}
              autoComplete="tel"
              placeholder="+1 555 123 4567"
              required
              aria-required="true"
              aria-invalid={isPhoneInvalid || undefined}
              aria-describedby={isPhoneInvalid ? 'sms-consent-error-banner' : undefined}
              value={phone}
              onChange={(event) => {
                setPhone(event.target.value)
                clearInteractiveError()
              }}
              className={`w-full rounded-lg border bg-white px-3.5 py-2.5 text-[15px] leading-[1.4] text-[#111111] placeholder:text-[#9A958E] transition-colors focus:outline-none ${
                isPhoneInvalid
                  ? 'border-[#B91C1C] focus:border-[#B91C1C] focus:ring-2 focus:ring-[#B91C1C]/15'
                  : 'border-[#D8D4CC] hover:border-[#B5B0A6] focus:border-[#0B0B0B] focus:ring-2 focus:ring-[#0B0B0B]/10'
              }`}
            />
          </div>

          <div>
            <label
              htmlFor="sms-consent-email"
              className="block mb-1.5 text-[13px] font-medium text-[#111111]"
            >
              Email address{' '}
              <span className="font-normal text-[#73706A]">(optional)</span>
            </label>
            <input
              id="sms-consent-email"
              name="email"
              type="email"
              maxLength={190}
              autoComplete="email"
              placeholder="you@example.com"
              aria-invalid={isEmailInvalid || undefined}
              aria-describedby={isEmailInvalid ? 'sms-consent-error-banner' : undefined}
              value={email}
              onChange={(event) => {
                setEmail(event.target.value)
                clearInteractiveError()
              }}
              className={`w-full rounded-lg border bg-white px-3.5 py-2.5 text-[15px] leading-[1.4] text-[#111111] placeholder:text-[#9A958E] transition-colors focus:outline-none ${
                isEmailInvalid
                  ? 'border-[#B91C1C] focus:border-[#B91C1C] focus:ring-2 focus:ring-[#B91C1C]/15'
                  : 'border-[#D8D4CC] hover:border-[#B5B0A6] focus:border-[#0B0B0B] focus:ring-2 focus:ring-[#0B0B0B]/10'
              }`}
            />
          </div>
        </div>

        {/* Optional SMS Consent Block (strictly unchecked by default) */}
        <div className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="text-[14px] font-semibold tracking-[-0.01em] text-[#0B0B0B]">
              Order &amp; Customer Support SMS
            </span>
            <span
              data-testid="sms-consent-optional-badge"
              className="inline-flex items-center rounded-full border border-[#DCD8D0] bg-[#ECEAE4] px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#4A4742]"
            >
              Optional
            </span>
          </div>

          <div className="flex items-start gap-3">
            <input
              id="sms-consent-sms-opt-in"
              name="sms_consent"
              type="checkbox"
              checked={smsConsent}
              onChange={(event) => {
                setSmsConsent(event.target.checked)
                clearInteractiveError()
              }}
              className="mt-1 h-[18px] w-[18px] shrink-0 cursor-pointer rounded border border-[#BDB8AE] accent-[#0B0B0B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B0B0B]"
            />
            <label
              htmlFor="sms-consent-sms-opt-in"
              className="cursor-pointer text-[14px] leading-[1.6] text-[#1F1F1F] select-none"
            >
              {SMS_CONSENT_ORDER_SUPPORT_COPY}
            </label>
          </div>

          <p
            data-testid="sms-consent-optional-disclaimer"
            className="mt-3.5 mb-0 border-t border-[#E5E2DC] pt-3 text-[13px] leading-[1.55] text-[#4A4742]"
          >
            {SMS_CONSENT_OPTIONAL_DISCLAIMER}
          </p>
        </div>

        {/* Independent Required Terms & Privacy Checkbox (strictly unchecked by default) */}
        <div
          className={`rounded-xl border p-4 sm:p-5 transition-colors ${
            isTermsInvalid
              ? 'border-[#B91C1C] bg-[#FEF2F2]'
              : 'border-[#E5E2DC] bg-white'
          }`}
        >
          <div className="flex items-start gap-3">
            <input
              id="sms-consent-terms"
              name="terms_accepted"
              type="checkbox"
              checked={termsAccepted}
              required
              aria-required="true"
              aria-invalid={isTermsInvalid || undefined}
              aria-describedby={isTermsInvalid ? 'sms-consent-error-banner' : undefined}
              onChange={(event) => {
                setTermsAccepted(event.target.checked)
                clearInteractiveError()
              }}
              className="mt-1 h-[18px] w-[18px] shrink-0 cursor-pointer rounded border border-[#BDB8AE] accent-[#0B0B0B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B0B0B]"
            />
            <label
              htmlFor="sms-consent-terms"
              className="cursor-pointer text-[14px] leading-[1.6] text-[#1F1F1F] select-none"
            >
              <span data-testid="sms-consent-terms-copy">
                {renderTermsCopyWithLinks(SMS_CONSENT_TERMS_COPY)}
              </span>{' '}
              <span aria-hidden="true" className="font-semibold text-[#B91C1C]">
                *
              </span>
            </label>
          </div>
        </div>

        {error ? (
          <div
            id="sms-consent-error-banner"
            role="alert"
            aria-live="assertive"
            data-testid="sms-consent-error"
            className="flex items-start gap-3 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3.5 text-[14px] leading-[1.55] text-[#991B1B]"
          >
            <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="m-0 font-medium">{error.message}</p>
              {cooldownSeconds > 0 ? (
                <p
                  data-testid="sms-consent-cooldown"
                  className="m-0 text-[13px] text-[#7F1D1D] tabular-nums"
                >
                  Please wait {formatCountdown(cooldownSeconds)} before trying again.
                </p>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="pt-1 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <button
            type="submit"
            data-testid="sms-consent-submit"
            disabled={isButtonDisabled}
            aria-busy={isSubmitting || undefined}
            className="inline-flex w-full sm:w-auto items-center justify-center gap-2 rounded-full bg-[#0B0B0B] px-7 py-3 text-[14px] font-medium text-white transition-colors hover:bg-[#262626] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B0B0B] disabled:cursor-not-allowed disabled:bg-[#8C8984] cursor-pointer"
          >
            {isSubmitting ? (
              <>
                <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                <span>Saving preferences...</span>
              </>
            ) : cooldownSeconds > 0 ? (
              <span className="tabular-nums">
                Try again in {formatCountdown(cooldownSeconds)}
              </span>
            ) : (
              <span>Save my preferences</span>
            )}
          </button>

          <p className="m-0 flex items-center gap-1.5 text-[12px] leading-[1.5] text-[#73706A]">
            <ShieldCheck aria-hidden="true" className="h-4 w-4 shrink-0 text-[#4A4742]" />
            <span>Your mobile number is never sold or shared for marketing.</span>
          </p>
        </div>
      </form>
    </div>
  )
}
