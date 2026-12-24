'use client'

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type Dispatch,
  type FormEvent,
  type SetStateAction,
} from 'react'
import Link from 'next/link'
import { ChevronRight, MessageSquare, X } from 'lucide-react'
import {
  useCrispUiState,
  useIsCrispEnabled,
} from '@/components/chat/CrispChatProvider'
import { useContactChannels } from '@/components/contact/ContactChannelsProvider'
import {
  ChannelGlyph,
  getChannelDisplayLabel,
} from '@/components/storefront/ContactChannelMenuPanel'
import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import {
  PROTECTED_CONTACT_CONFIG,
  type ContactChannelDefinition,
} from '@/content/pages/contact-config'
import {
  describeAccountError,
  isValidAccountEmail,
  loginWithAccountPassword,
  normalizeAccountEmail,
  normalizeOtpCode,
  requestAccountOtp,
  verifyAccountOtp,
  type AccountCustomerProfile,
} from '@/lib/account-api'
import {
  getResolvedChannelDefinition,
  type ContactChannelId,
} from '@/lib/contact-channels'
import { openCrispChat } from '@/lib/crisp'
import { MOBILE_TABBAR_GOOGLE_LOGIN_HREF } from '@/lib/mobile-tabbar'
import {
  createOtpCooldownState,
  getOtpStatus,
  hasAnyActiveOtpDeadline,
  pruneExpiredOtpCooldowns,
  recordOtpRateLimited,
  recordOtpSent,
  resolveContinueEmailOtpAction,
  resolveSwitchToOtpAction,
  type OtpCooldownState,
} from '@/lib/otp-cooldown-state'
import { StoreApiError } from '@/lib/store-api'
import { trackChatHistoryAuthClick, trackContact, trackOpenContactWidget } from '@/lib/tracking'

type InlineAuthStep = 'email' | 'otp' | 'password'

type QuickSheetEntry =
  | { kind: 'live_chat'; id: 'live_chat' }
  | {
      kind: 'direct'
      id: 'sms' | 'whatsapp' | 'phone' | 'email'
      channel: ContactChannelDefinition
    }

function formatFallbackMethodNames(names: string[]): string {
  if (names.length === 0) return ''
  if (names.length === 1) return names[0]!
  if (names.length === 2) return `${names[0]} or ${names[1]}`
  return `${names.slice(0, -1).join(', ')}, or ${names[names.length - 1]}`
}

function getChannelSubtitle(channel: ContactChannelDefinition): string {
  if (channel.displayValue) return channel.displayValue
  return channel.helper
}

function maskEmailForDisplay(email: string): string {
  const atIndex = email.indexOf('@')
  if (atIndex <= 0) return email
  const local = email.slice(0, atIndex)
  const domain = email.slice(atIndex + 1)
  if (local.length <= 2) {
    return `${local[0]}***@${domain}`
  }
  return `${local.slice(0, 2)}***@${domain}`
}

export interface MobileMessageGuestSheetProps {
  id: string
  otpState?: OtpCooldownState
  setOtpState?: Dispatch<SetStateAction<OtpCooldownState>>
  onClose: (restoreFocus?: boolean) => void
  onAuthenticated: (customer: AccountCustomerProfile) => Promise<void> | void
}

/**
 * Layout 2 Guest Message Sheet anchored directly above the center `Message` button.
 * - Strictly opaque solid surfaces (#FFFFFF / #0B0B0B / #F7F6F3 / #E5E2DC) with centered
 *   downward pointer and `#0B0B0B/45` scrim (zero glassmorphism).
 * - Upper section: authentic live `Contact us` channels from `ContactChannelsProvider`
 *   (Live Chat + iMessage/SMS + WhatsApp + Call us + optional Item 419 Email Support),
 *   preserving live switches, sticky rotation, and Item 455 `OpenContactWidget` + `Contact` tracking.
 * - Lower warm-stone card (explicitly masked with `data-clarity-mask="true"`, immediately visible
 *   without tab switching): in-place 2-step email verification sign-in/sign-up flow with
 *   `Already have a code?`, Google & Password secondary actions, opening `/account/chat-history`
 *   via privacy-boundary-safe navigation upon verification.
 */
export function MobileMessageGuestSheet({
  id,
  otpState: controlledOtpState,
  setOtpState: controlledSetOtpState,
  onClose,
  onAuthenticated,
}: MobileMessageGuestSheetProps) {
  const titleId = useId()
  const emailInputId = useId()
  const otpInputId = useId()
  const passwordInputId = useId()

  const contactChannels = useContactChannels()
  const showLiveChat = useIsCrispEnabled()
  const { unreadCount, loadFailed, canRetryLoad } = useCrispUiState()
  const optInUrl = PROTECTED_CONTACT_CONFIG.smsConsent.href || '/sms-consent'

  const [authStep, setAuthStep] = useState<InlineAuthStep>('email')
  const [email, setEmail] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [infoMessage, setInfoMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [resending, setResending] = useState(false)
  const [localOtpState, setLocalOtpState] = useState<OtpCooldownState>(() =>
    createOtpCooldownState()
  )
  const otpState = controlledOtpState ?? localOtpState
  const setOtpState = controlledSetOtpState ?? setLocalOtpState
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now())

  const mountedRef = useRef(true)
  const submitInFlightRef = useRef(false)
  const resendInFlightRef = useRef(false)
  const signinSectionRef = useRef<HTMLDivElement | null>(null)
  const emailInputRef = useRef<HTMLInputElement | null>(null)
  const otpInputRef = useRef<HTMLInputElement | null>(null)
  const passwordInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const closeSheetCleanly = (restoreFocus = false) => {
    setPassword('')
    setShowPassword(false)
    onClose(restoreFocus)
  }

  // Escape key dismissal
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      setPassword('')
      setShowPassword(false)
      onClose(true)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [onClose])

  // Countdown tick strictly while an OTP cooldown or 429 rate-limit window is active
  useEffect(() => {
    if (!hasAnyActiveOtpDeadline(otpState, Date.now())) return
    const timer = window.setInterval(() => {
      const tick = Date.now()
      setNowTickMs(tick)
      setOtpState((prev) => pruneExpiredOtpCooldowns(prev, tick))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [otpState])

  // Keep the active in-place verification step smoothly in view & focused
  useEffect(() => {
    if (authStep === 'email') return
    const frameId = window.requestAnimationFrame(() => {
      signinSectionRef.current?.scrollIntoView?.({ block: 'nearest' })
      if (authStep === 'otp') {
        otpInputRef.current?.focus({ preventScroll: true })
      } else if (authStep === 'password') {
        passwordInputRef.current?.focus({ preventScroll: true })
      }
    })
    return () => window.cancelAnimationFrame(frameId)
  }, [authStep])

  const quickEntries = useMemo<QuickSheetEntry[]>(() => {
    const out: QuickSheetEntry[] = []
    for (const rawId of contactChannels.surfaces.quick) {
      const channelId = rawId as ContactChannelId
      if (channelId === 'live_chat') {
        if (showLiveChat) {
          out.push({ kind: 'live_chat', id: 'live_chat' })
        }
        continue
      }
      if (
        channelId === 'sms' ||
        channelId === 'whatsapp' ||
        channelId === 'phone' ||
        channelId === 'email'
      ) {
        const def = getResolvedChannelDefinition(contactChannels, channelId)
        if (def) {
          out.push({ kind: 'direct', id: channelId, channel: def })
        }
      }
    }
    return out
  }, [contactChannels, showLiveChat])

  const liveChatFallbackList = useMemo(() => {
    const names: string[] = []
    for (const entry of quickEntries) {
      if (entry.kind !== 'direct') continue
      if (entry.id === 'sms') names.push('SMS')
      else if (entry.id === 'whatsapp') names.push('WhatsApp')
      else if (entry.id === 'phone') names.push('phone')
      else if (entry.id === 'email') names.push('email')
    }
    return formatFallbackMethodNames(names)
  }, [quickEntries])

  const normalizedEmail = normalizeAccountEmail(email)
  const loginOtpStatus = getOtpStatus(otpState, normalizedEmail, 'login', nowTickMs)

  const sendLoginOtp = async (
    isResend = false
  ): Promise<{ ok: boolean; rateLimited?: boolean }> => {
    if (submitInFlightRef.current || resendInFlightRef.current) {
      return { ok: false }
    }
    if (!isValidAccountEmail(normalizedEmail)) {
      setErrorMessage('Please enter a valid email address.')
      emailInputRef.current?.focus({ preventScroll: true })
      return { ok: false }
    }

    const inFlight = isResend ? resendInFlightRef : submitInFlightRef
    const setBusy = isResend ? setResending : setSubmitting
    inFlight.current = true
    setBusy(true)
    setErrorMessage(null)

    try {
      const receipt = await requestAccountOtp({
        email: normalizedEmail,
        purpose: 'login',
      })
      if (!mountedRef.current) return { ok: false }
      const cooldown = receipt.cooldown_seconds || 60
      const now = Date.now()
      setNowTickMs(now)
      setOtpState((prev) =>
        recordOtpSent(prev, normalizedEmail, 'login', cooldown, now)
      )
      setInfoMessage('We sent a 6-digit verification code to your email.')
      return { ok: true }
    } catch (err) {
      if (!mountedRef.current) return { ok: false }
      const msg = describeAccountError(err)
      let rateLimited = false
      if (err instanceof StoreApiError && err.status === 429) {
        rateLimited = true
        const retryAfter =
          typeof err.retryAfterSeconds === 'number' && err.retryAfterSeconds > 0
            ? err.retryAfterSeconds
            : 60
        const now = Date.now()
        setNowTickMs(now)
        setOtpState((prev) =>
          recordOtpRateLimited(prev, normalizedEmail, 'login', retryAfter, now)
        )
        setInfoMessage(null)
      }
      setErrorMessage(msg)
      return { ok: false, rateLimited }
    } finally {
      inFlight.current = false
      if (mountedRef.current) setBusy(false)
    }
  }

  const handleEmailContinue = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting || submitInFlightRef.current || resending) return
    if (!isValidAccountEmail(normalizedEmail)) {
      setErrorMessage('Please enter a valid email address.')
      emailInputRef.current?.focus({ preventScroll: true })
      return
    }
    setEmail(normalizedEmail)
    setPassword('')
    setShowPassword(false)
    const now = Date.now()
    setNowTickMs(now)
    const nextAction = resolveContinueEmailOtpAction(
      otpState,
      normalizedEmail,
      now
    )
    if (nextAction.action === 'rate_limited') {
      setInfoMessage(null)
      setErrorMessage(nextAction.errorMessage)
      return
    }
    if (nextAction.action === 'resume_sent_otp') {
      setErrorMessage(null)
      setInfoMessage('We already sent a 6-digit verification code to your email.')
      setOtpCode('')
      setAuthStep('otp')
      return
    }

    trackChatHistoryAuthClick('send_code')
    const res = await sendLoginOtp(false)
    if (!mountedRef.current) return
    if (res.ok) {
      setOtpCode('')
      setAuthStep('otp')
    }
  }

  const handleDirectCodeFromEmail = () => {
    if (submitting || submitInFlightRef.current || resending) return
    if (!isValidAccountEmail(normalizedEmail)) {
      setErrorMessage('Please enter your email address first.')
      emailInputRef.current?.focus({ preventScroll: true })
      return
    }
    setEmail(normalizedEmail)
    setPassword('')
    setShowPassword(false)
    setErrorMessage(null)
    setInfoMessage(
      loginOtpStatus.hasSent
        ? 'Enter the 6-digit verification code sent to your email.'
        : 'Enter the 6-digit verification code for your email.'
    )
    setOtpCode('')
    setAuthStep('otp')
  }

  const handleVerifyOtp = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting || submitInFlightRef.current) return
    const cleanCode = normalizeOtpCode(otpCode)
    if (cleanCode.length !== 6) {
      setErrorMessage('Please enter the complete 6-digit verification code.')
      return
    }

    submitInFlightRef.current = true
    setSubmitting(true)
    setErrorMessage(null)
    try {
      const res = await verifyAccountOtp({
        email: normalizedEmail,
        code: cleanCode,
      })
      if (!mountedRef.current) return
      await onAuthenticated(res.customer)
    } catch (err) {
      if (!mountedRef.current) return
      setErrorMessage(describeAccountError(err))
    } finally {
      submitInFlightRef.current = false
      if (mountedRef.current) setSubmitting(false)
    }
  }

  const handlePasswordSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting || submitInFlightRef.current) return
    if (!isValidAccountEmail(normalizedEmail)) {
      setErrorMessage('Please enter a valid email address.')
      setAuthStep('email')
      return
    }
    if (!password) {
      setErrorMessage('Please enter your password.')
      return
    }

    submitInFlightRef.current = true
    setSubmitting(true)
    setErrorMessage(null)
    try {
      const res = await loginWithAccountPassword({
        email: normalizedEmail,
        password,
      })
      if (!mountedRef.current) return
      setPassword('')
      setShowPassword(false)
      await onAuthenticated(res.customer)
    } catch (err) {
      if (!mountedRef.current) return
      setErrorMessage(describeAccountError(err))
    } finally {
      submitInFlightRef.current = false
      if (mountedRef.current) setSubmitting(false)
    }
  }

  const handleSwitchToPassword = () => {
    if (submitting || submitInFlightRef.current) return
    if (!isValidAccountEmail(normalizedEmail)) {
      setErrorMessage('Please enter your email address first.')
      setAuthStep('email')
      emailInputRef.current?.focus({ preventScroll: true })
      return
    }
    setEmail(normalizedEmail)
    setErrorMessage(null)
    setInfoMessage(null)
    setPassword('')
    setShowPassword(false)
    setAuthStep('password')
  }

  const handleSwitchBackToOtp = async () => {
    if (submitting || submitInFlightRef.current || resending) return
    if (!isValidAccountEmail(normalizedEmail)) {
      setPassword('')
      setShowPassword(false)
      setAuthStep('email')
      return
    }
    setPassword('')
    setShowPassword(false)
    setErrorMessage(null)
    setInfoMessage(null)

    const now = Date.now()
    setNowTickMs(now)
    const nextAction = resolveSwitchToOtpAction(otpState, normalizedEmail, now)
    if (nextAction.action === 'show_rate_limited_otp') {
      setErrorMessage(nextAction.errorMessage)
      setInfoMessage(null)
      setOtpCode('')
      setAuthStep('otp')
      return
    }
    if (nextAction.action === 'show_sent_otp') {
      setErrorMessage(null)
      setInfoMessage('Enter the 6-digit verification code sent to your email.')
      setOtpCode('')
      setAuthStep('otp')
      return
    }

    const res = await sendLoginOtp(false)
    if (!mountedRef.current) return
    if (res.ok || res.rateLimited) {
      setOtpCode('')
      setAuthStep('otp')
    }
  }

  const handleChangeEmail = () => {
    if (submitting || submitInFlightRef.current) return
    setAuthStep('email')
    setOtpCode('')
    setPassword('')
    setShowPassword(false)
    setErrorMessage(null)
    setInfoMessage(null)
    window.requestAnimationFrame(() => {
      emailInputRef.current?.focus({ preventScroll: true })
    })
  }

  const handleOtpPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData('text')
    const digits = normalizeOtpCode(pasted)
    if (digits) {
      event.preventDefault()
      setOtpCode(digits)
    }
  }

  return (
    <>
      {/* Solid semi-transparent scrim (strictly zero glassmorphism) */}
      <div
        aria-hidden="true"
        data-testid="mobile-message-sheet-backdrop"
        onClick={() => closeSheetCleanly(true)}
        className="fixed inset-0 z-[46] bg-[#0B0B0B]/45 md:hidden d4u-overlay-animate"
      />

      {/* Anchored Layout 2 Card directly above centered Message medallion */}
      <div
        className="pointer-events-none fixed inset-x-0 z-[47] px-3 md:hidden"
        style={{
          bottom: 'calc(max(0.5rem, env(safe-area-inset-bottom, 0px)) + 88px)',
        }}
      >
        <div
          id={id}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          data-testid="mobile-message-guest-sheet"
          data-layout="layout-2"
          data-auth-step={authStep}
          className="pointer-events-auto relative mx-auto w-full max-w-[396px] rounded-2xl border border-[#E5E2DC] bg-white text-[#0B0B0B] shadow-[0_14px_34px_rgba(11,11,11,0.22)]"
        >
          {/* Crisp centered downward pointer anchored toward Message medallion */}
          <span
            aria-hidden="true"
            data-testid="mobile-message-sheet-pointer"
            className="pointer-events-none absolute left-1/2 -bottom-[6px] h-[12px] w-[12px] -translate-x-1/2 rotate-45 border-r border-b border-[#E5E2DC] bg-white"
          />

          <div className="max-h-[calc(100dvh-8.5rem)] overflow-y-auto overscroll-contain rounded-2xl bg-white p-3">
            {/* Compact Header: Contact us + Close X (no dual-tab bar) */}
            <div className="flex items-center justify-between gap-2 pb-2">
              <h2
                id={titleId}
                className="m-0 text-[15px] font-bold leading-tight tracking-[-0.015em] text-[#0B0B0B]"
              >
                Contact us
              </h2>
              <button
                type="button"
                onClick={() => closeSheetCleanly(true)}
                aria-label="Close contact menu"
                data-testid="mobile-message-sheet-close"
                className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[#E5E2DC] bg-[#F7F6F3] text-[#0B0B0B] transition-colors hover:bg-[#EFECE6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" strokeWidth={2.2} aria-hidden="true" />
              </button>
            </div>

            {/* UPPER SECTION: Authentic Contact us Channels (Live ContactChannelsProvider + Item 419 + Item 455 tracking) */}
            <div data-testid="mobile-message-contact-panel">
              {quickEntries.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  {quickEntries.map((entry) => {
                    if (entry.kind === 'live_chat') {
                      return (
                        <div key="live_chat">
                          <button
                            type="button"
                            onClick={() => {
                              const opened = openCrispChat()
                              if (opened) {
                                trackContact({
                                  placement: 'mobile_chat_drawer',
                                  channel: 'live_chat',
                                  pageType: 'mobile_chat_drawer',
                                })
                                closeSheetCleanly(false)
                              }
                            }}
                            data-contact-channel-action="true"
                            data-contact-channel-id="live_chat"
                            data-testid="mobile-message-channel-live-chat"
                            className="group flex w-full items-center gap-2.5 rounded-xl border border-[#ECEAE4] bg-white px-2.5 py-[7px] text-left transition-colors hover:bg-[#F7F6F3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer"
                          >
                            <span className="relative inline-flex h-[32px] w-[32px] shrink-0 items-center justify-center rounded-full bg-[#0B0B0B] text-white">
                              <MessageSquare
                                aria-hidden="true"
                                className="h-[16px] w-[16px]"
                                strokeWidth={1.9}
                              />
                              <span
                                aria-hidden="true"
                                className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-[#16A34A]"
                              />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-1.5">
                                <span className="block text-[13px] font-bold leading-tight text-[#0B0B0B]">
                                  Live Chat
                                </span>
                                {unreadCount > 0 ? (
                                  <span
                                    aria-label={`${unreadCount} unread ${unreadCount === 1 ? 'message' : 'messages'}`}
                                    className="inline-flex h-[16px] min-w-[16px] items-center justify-center rounded-full bg-[#0B0B0B] px-1 text-[9.5px] font-semibold leading-none text-white tabular-nums"
                                  >
                                    {unreadCount > 9 ? '9+' : unreadCount}
                                  </span>
                                ) : null}
                              </span>
                              <span className="mt-0.5 block truncate text-[11px] leading-tight text-[#6E6A63]">
                                Instant reply from our team
                              </span>
                            </span>
                            <ChevronRight
                              aria-hidden="true"
                              className="h-4 w-4 shrink-0 text-[#8A867E] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[#0B0B0B]"
                              strokeWidth={2}
                            />
                          </button>
                          {loadFailed ? (
                            <p
                              role="status"
                              className="m-0 mt-1.5 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-[11px] leading-[1.4] text-[#555555]"
                            >
                              {liveChatFallbackList
                                ? canRetryLoad
                                  ? `Unable to connect. Tap Live Chat to retry, or reach us via ${liveChatFallbackList} below.`
                                  : `Live chat is unavailable right now. Please reach us via ${liveChatFallbackList} below.`
                                : canRetryLoad
                                  ? 'Unable to connect. Tap Live Chat to retry, or visit our Contact page below.'
                                  : 'Live chat is unavailable right now. Please visit our Contact page below.'}
                            </p>
                          ) : null}
                        </div>
                      )
                    }

                    const resolvedChannel = entry.channel
                    return (
                      <TrackedContactLink
                        key={resolvedChannel.id}
                        href={resolvedChannel.href}
                        placement="mobile_chat_drawer"
                        channel={resolvedChannel.id}
                        pageType="mobile_chat_drawer"
                        target={resolvedChannel.external ? '_blank' : undefined}
                        rel={
                          resolvedChannel.external
                            ? 'noopener noreferrer'
                            : undefined
                        }
                        data-contact-channel-action="true"
                        data-contact-channel-id={resolvedChannel.id}
                        data-testid={`mobile-message-channel-${resolvedChannel.id}`}
                        className="group flex items-center gap-2.5 rounded-xl border border-[#ECEAE4] bg-white px-2.5 py-[7px] text-left no-underline transition-colors hover:bg-[#F7F6F3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B]"
                      >
                        <span className="inline-flex h-[32px] w-[32px] shrink-0 items-center justify-center rounded-full bg-[#0B0B0B] text-white">
                          <ChannelGlyph id={resolvedChannel.id} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-[13px] font-bold leading-tight text-[#0B0B0B]">
                            {getChannelDisplayLabel(resolvedChannel)}
                          </span>
                          <span className="mt-0.5 block truncate text-[11px] leading-tight text-[#6E6A63] tabular-nums">
                            {getChannelSubtitle(resolvedChannel)}
                          </span>
                        </span>
                        <ChevronRight
                          aria-hidden="true"
                          className="h-4 w-4 shrink-0 text-[#8A867E] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[#0B0B0B]"
                          strokeWidth={2}
                        />
                      </TrackedContactLink>
                    )
                  })}
                </div>
              ) : (
                <div
                  data-testid="mobile-message-empty-fallback"
                  className="rounded-xl border border-[#ECEAE4] bg-[#F7F6F3] px-3 py-2.5 text-[12px] leading-relaxed text-[#555555]"
                >
                  Direct quick options are currently unavailable. Visit our
                  Contact page to reach our concierge.
                </div>
              )}
            </div>

            {/* Subtle Divider Hairline + Label */}
            <div className="my-2.5 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.09em] text-[#8A867E]">
              <span aria-hidden="true" className="h-px flex-1 bg-[#ECEAE4]" />
              <span>Already Chatted With Us?</span>
              <span aria-hidden="true" className="h-px flex-1 bg-[#ECEAE4]" />
            </div>

            {/* LOWER WARM-STONE CARD: Direct Email Sign-In / Sign-Up -> In-Place 6-Digit OTP (Clarity-masked) */}
            <div
              ref={signinSectionRef}
              data-clarity-mask="true"
              data-testid="mobile-message-signin-panel"
              className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-2.5 space-y-2"
            >
              {infoMessage ? (
                <p
                  role="status"
                  data-testid="mobile-message-auth-info"
                  className="m-0 rounded-lg border border-[#E5E2DC] bg-white px-2.5 py-1.5 text-[11.5px] leading-snug text-[#3E3B36]"
                >
                  {infoMessage}
                </p>
              ) : null}

              {errorMessage ? (
                <p
                  role="alert"
                  data-testid="mobile-message-auth-error"
                  className="m-0 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-1.5 text-[11.5px] font-medium leading-snug text-[#B91C1C]"
                >
                  {errorMessage}
                </p>
              ) : null}

              {/* STEP 1: Direct Email Input + Send Code Pill */}
              {authStep === 'email' ? (
                <div className="space-y-2">
                  <p className="m-0 text-[11.5px] font-semibold leading-snug text-[#3E3B36]">
                    Sign in or create an account with email to view chat history
                  </p>
                  <form
                    onSubmit={handleEmailContinue}
                    className="flex items-center gap-1.5"
                    noValidate
                  >
                    <label htmlFor={emailInputId} className="sr-only">
                      Email address
                    </label>
                    <input
                      ref={emailInputRef}
                      id={emailInputId}
                      type="email"
                      required
                      autoComplete="email"
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value)
                        if (errorMessage) setErrorMessage(null)
                      }}
                      placeholder="name@example.com"
                      disabled={submitting}
                      data-testid="mobile-message-email-input"
                      className="h-9 min-w-0 flex-1 rounded-full border border-[#D9D5CD] bg-white px-3 text-[13px] text-[#0B0B0B] placeholder:text-[#8A867E] transition-colors focus:border-[#0B0B0B] focus:outline-none disabled:opacity-60"
                    />
                    <button
                      type="submit"
                      disabled={submitting}
                      data-testid="mobile-message-email-continue"
                      className="inline-flex h-9 shrink-0 items-center justify-center rounded-full bg-[#0B0B0B] px-3.5 text-[12px] font-bold text-white whitespace-nowrap transition-colors hover:bg-[#262626] disabled:opacity-55 cursor-pointer"
                    >
                      {submitting ? 'Sending…' : 'Send Code'}
                    </button>
                  </form>

                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] text-[#6E6A63]">
                    <button
                      type="button"
                      disabled={submitting || resending}
                      data-testid="mobile-message-already-have-code"
                      onClick={handleDirectCodeFromEmail}
                      className="font-semibold text-[#5C5851] underline underline-offset-2 hover:text-[#0B0B0B] disabled:opacity-45 cursor-pointer"
                    >
                      Already have a code?
                    </button>
                    <span className="inline-flex items-center gap-1.5 shrink-0">
                      <Link
                        href={MOBILE_TABBAR_GOOGLE_LOGIN_HREF}
                        prefetch={false}
                        data-testid="mobile-message-google-link"
                        onClick={() => {
                          trackChatHistoryAuthClick('google')
                          closeSheetCleanly(false)
                        }}
                        className="font-semibold text-[#0B0B0B] underline underline-offset-2 hover:opacity-75"
                      >
                        Google
                      </Link>
                      <span aria-hidden="true" className="text-[#C7C2B9]">
                        ·
                      </span>
                      <button
                        type="button"
                        disabled={submitting}
                        data-testid="mobile-message-switch-password"
                        onClick={() => {
                          trackChatHistoryAuthClick('password')
                          handleSwitchToPassword()
                        }}
                        className="font-semibold text-[#0B0B0B] underline underline-offset-2 hover:opacity-75 disabled:opacity-45 cursor-pointer"
                      >
                        Password
                      </button>
                    </span>
                  </div>
                </div>
              ) : null}

              {/* STEP 2A: In-Place 6-Digit Verification Code */}
              {authStep === 'otp' ? (
                <form
                  onSubmit={handleVerifyOtp}
                  className="space-y-2.5"
                  noValidate
                >
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-[#E5E2DC] bg-white px-2.5 py-1.5 text-[11.5px]">
                    <span
                      data-testid="mobile-message-masked-email"
                      className="truncate font-semibold text-[#0B0B0B]"
                    >
                      {maskEmailForDisplay(normalizedEmail)}
                    </span>
                    <button
                      type="button"
                      disabled={submitting}
                      data-testid="mobile-message-change-email"
                      onClick={handleChangeEmail}
                      className="shrink-0 font-semibold text-[#5C5851] underline underline-offset-2 hover:text-[#0B0B0B] disabled:opacity-45 cursor-pointer"
                    >
                      Change email
                    </button>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor={otpInputId}
                      className="block text-[11.5px] font-bold text-[#0B0B0B]"
                    >
                      Enter 6-digit code
                    </label>
                    <input
                      ref={otpInputRef}
                      id={otpInputId}
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      autoComplete="one-time-code"
                      value={otpCode}
                      onPaste={handleOtpPaste}
                      onChange={(e) => {
                        setOtpCode(normalizeOtpCode(e.target.value))
                        if (errorMessage) setErrorMessage(null)
                      }}
                      placeholder="000000"
                      disabled={submitting}
                      data-testid="mobile-message-otp-input"
                      className="h-10 w-full rounded-xl border border-[#D4D0C8] bg-white px-3 text-center font-mono text-[18px] font-bold tracking-[0.38em] text-[#0B0B0B] placeholder:text-[#BDB8AE] tabular-nums focus:border-[#0B0B0B] focus:outline-none disabled:opacity-60"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={submitting || otpCode.length !== 6}
                    data-testid="mobile-message-verify-otp"
                    className="flex h-9 w-full items-center justify-center rounded-full bg-[#0B0B0B] px-4 text-[12.5px] font-bold text-white transition-colors hover:bg-[#262626] disabled:opacity-45 cursor-pointer"
                  >
                    {submitting ? 'Verifying…' : 'Verify & Open Messages'}
                  </button>

                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    {loginOtpStatus.rateLimitSeconds > 0 ? (
                      <span
                        data-testid="mobile-message-resend-countdown"
                        className="text-[#6E6A63] tabular-nums"
                      >
                        Try again in {loginOtpStatus.rateLimitSeconds}s
                      </span>
                    ) : loginOtpStatus.sentCooldownSeconds > 0 ? (
                      <span
                        data-testid="mobile-message-resend-countdown"
                        className="text-[#6E6A63] tabular-nums"
                      >
                        Resend in {loginOtpStatus.sentCooldownSeconds}s
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={resending || submitting}
                        data-testid="mobile-message-resend-otp"
                        onClick={() => void sendLoginOtp(true)}
                        className="font-semibold text-[#0B0B0B] underline underline-offset-2 hover:opacity-75 disabled:opacity-45 cursor-pointer"
                      >
                        {resending ? 'Sending…' : 'Resend code'}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={submitting}
                      data-testid="mobile-message-otp-use-password"
                      onClick={handleSwitchToPassword}
                      className="font-semibold text-[#5C5851] underline underline-offset-2 hover:text-[#0B0B0B] disabled:opacity-45 cursor-pointer"
                    >
                      Use password instead
                    </button>
                  </div>
                </form>
              ) : null}

              {/* STEP 2B: In-Place Password Sign-In */}
              {authStep === 'password' ? (
                <form
                  onSubmit={handlePasswordSubmit}
                  className="space-y-2.5"
                  noValidate
                >
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-[#E5E2DC] bg-white px-2.5 py-1.5 text-[11.5px]">
                    <span
                      data-testid="mobile-message-masked-email"
                      className="truncate font-semibold text-[#0B0B0B]"
                    >
                      {maskEmailForDisplay(normalizedEmail)}
                    </span>
                    <button
                      type="button"
                      disabled={submitting}
                      data-testid="mobile-message-change-email"
                      onClick={handleChangeEmail}
                      className="shrink-0 font-semibold text-[#5C5851] underline underline-offset-2 hover:text-[#0B0B0B] disabled:opacity-45 cursor-pointer"
                    >
                      Change email
                    </button>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <label
                        htmlFor={passwordInputId}
                        className="block text-[11.5px] font-bold text-[#0B0B0B]"
                      >
                        Password
                      </label>
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        className="text-[11px] font-semibold text-[#5C5851] hover:text-[#0B0B0B] cursor-pointer"
                      >
                        {showPassword ? 'Hide' : 'Show'}
                      </button>
                    </div>
                    <input
                      ref={passwordInputRef}
                      id={passwordInputId}
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value)
                        if (errorMessage) setErrorMessage(null)
                      }}
                      placeholder="Enter your password"
                      disabled={submitting}
                      data-testid="mobile-message-password-input"
                      className="h-9 w-full rounded-xl border border-[#D4D0C8] bg-white px-3 text-[13px] text-[#0B0B0B] placeholder:text-[#8A867E] focus:border-[#0B0B0B] focus:outline-none disabled:opacity-60"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    data-testid="mobile-message-password-submit"
                    className="flex h-9 w-full items-center justify-center rounded-full bg-[#0B0B0B] px-4 text-[12.5px] font-bold text-white transition-colors hover:bg-[#262626] disabled:opacity-55 cursor-pointer"
                  >
                    {submitting ? 'Signing in…' : 'Sign in & Open Messages'}
                  </button>

                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <button
                      type="button"
                      disabled={submitting || resending}
                      data-testid="mobile-message-password-use-otp"
                      onClick={() => void handleSwitchBackToOtp()}
                      className="font-semibold text-[#0B0B0B] underline underline-offset-2 hover:opacity-75 disabled:opacity-45 cursor-pointer"
                    >
                      Use 6-digit email code
                    </button>
                    <Link
                      href="/account/login?mode=reset&next=%2Faccount%2Fchat-history"
                      prefetch={false}
                      onClick={() => closeSheetCleanly(false)}
                      className="text-[#6E6A63] underline underline-offset-2 hover:text-[#0B0B0B]"
                    >
                      Forgot password?
                    </Link>
                  </div>
                </form>
              ) : null}
            </div>

            {/* Bottom Links: More Contact Options + SMS Opt-in & Consent */}
            <div className="mt-2.5 border-t border-[#F0EEEA] pt-2 text-center">
              <Link
                href="/contact"
                prefetch={false}
                data-testid="mobile-message-more-options"
                onClick={() => {
                  if (quickEntries.length > 0) {
                    trackOpenContactWidget('more_options', 'mobile_chat_drawer')
                  }
                  closeSheetCleanly(false)
                }}
                className="inline-flex items-center justify-center gap-1 py-0.5 text-[12px] font-semibold text-[#3E3B36] no-underline transition-colors hover:text-[#0B0B0B]"
              >
                <span>
                  {quickEntries.length === 0
                    ? 'Visit Contact Page'
                    : 'More contact options'}
                </span>
                <span aria-hidden="true">→</span>
              </Link>
              <div className="mt-0.5">
                <Link
                  href={optInUrl}
                  prefetch={false}
                  data-testid="mobile-message-sms-consent"
                  onClick={() => closeSheetCleanly(false)}
                  className="inline-block text-[10.5px] text-[#8C8881] no-underline transition-colors hover:text-[#0B0B0B]"
                >
                  SMS Opt-in &amp; Consent
                </Link>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}
