'use client'

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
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
  type OtpCooldownState,
} from '@/lib/otp-cooldown-state'
import { StoreApiError } from '@/lib/store-api'
import { trackContact, trackOpenContactWidget } from '@/lib/tracking'

type GuestSheetTab = 'contact' | 'signin'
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

function GoogleMarkIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-[16px] w-[16px] shrink-0"
    >
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.14-4.06 1.14-3.12 0-5.77-2.11-6.72-4.95H1.28v3.1A11.99 11.99 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.28A7.2 7.2 0 0 1 4.9 12c0-.79.14-1.56.38-2.28v-3.1H1.28A12 12 0 0 0 0 12c0 1.94.46 3.77 1.28 5.38l4-3.1Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.77c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A11.99 11.99 0 0 0 1.28 6.62l4 3.1C6.23 6.88 8.88 4.77 12 4.77Z"
      />
    </svg>
  )
}

export interface MobileMessageGuestSheetProps {
  id: string
  onClose: (restoreFocus?: boolean) => void
  onAuthenticated: (customer: AccountCustomerProfile) => Promise<void> | void
}

/**
 * Layout 3 Guest Message Sheet anchored directly above the center `Message` button.
 * - Solid pure-white rounded card + warm-stone accents + centered downward pointer +
 *   solid semi-transparent `#0B0B0B/45` scrim (zero glassmorphism).
 * - Tab 1 (`Contact us`, default): 100% shares live `ContactChannelsProvider` switches,
 *   Item 419 Email Support, SMS/WhatsApp sticky pools, Crisp Live Chat, and Item 455
 *   `OpenContactWidget` + `Contact` analytics contract.
 * - Tab 2 (`Sign in · History`): In-place 2-step Email-First OTP sign-in (with Google
 *   return flow and password fallback) that unlocks `/account/chat-history` without
 *   leaving the current page during verification.
 */
export function MobileMessageGuestSheet({
  id,
  onClose,
  onAuthenticated,
}: MobileMessageGuestSheetProps) {
  const titleId = useId()
  const contactPanelId = useId()
  const signinPanelId = useId()
  const emailInputId = useId()
  const otpInputId = useId()
  const passwordInputId = useId()

  const contactChannels = useContactChannels()
  const showLiveChat = useIsCrispEnabled()
  const { unreadCount, loadFailed, canRetryLoad } = useCrispUiState()
  const optInUrl = PROTECTED_CONTACT_CONFIG.smsConsent.href || '/sms-consent'

  const [activeTab, setActiveTab] = useState<GuestSheetTab>('contact')
  const [authStep, setAuthStep] = useState<InlineAuthStep>('email')
  const [email, setEmail] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [infoMessage, setInfoMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [resending, setResending] = useState(false)
  const [otpState, setOtpState] = useState<OtpCooldownState>(() =>
    createOtpCooldownState()
  )
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now())

  const mountedRef = useRef(true)
  const submitInFlightRef = useRef(false)
  const resendInFlightRef = useRef(false)
  const emailInputRef = useRef<HTMLInputElement | null>(null)
  const otpInputRef = useRef<HTMLInputElement | null>(null)
  const passwordInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Escape key dismissal
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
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

  // Focus the active step input smoothly when entering OTP or Password step
  useEffect(() => {
    if (activeTab !== 'signin') return
    const frameId = window.requestAnimationFrame(() => {
      if (authStep === 'otp') {
        otpInputRef.current?.focus({ preventScroll: true })
      } else if (authStep === 'password') {
        passwordInputRef.current?.focus({ preventScroll: true })
      }
    })
    return () => window.cancelAnimationFrame(frameId)
  }, [activeTab, authStep])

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

  const sendLoginOtp = async (isResend = false): Promise<boolean> => {
    if (submitInFlightRef.current || resendInFlightRef.current) return false
    if (!isValidAccountEmail(normalizedEmail)) {
      setErrorMessage('Please enter a valid email address.')
      emailInputRef.current?.focus({ preventScroll: true })
      return false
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
      if (!mountedRef.current) return false
      const cooldown = receipt.cooldown_seconds || 60
      const now = Date.now()
      setNowTickMs(now)
      setOtpState((prev) =>
        recordOtpSent(prev, normalizedEmail, 'login', cooldown, now)
      )
      setInfoMessage(`Sent a 6-digit code to ${normalizedEmail}.`)
      return true
    } catch (err) {
      if (!mountedRef.current) return false
      const msg = describeAccountError(err)
      if (err instanceof StoreApiError && err.status === 429) {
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
      return false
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
      setInfoMessage(nextAction.infoMessage)
      setOtpCode('')
      setAuthStep('otp')
      return
    }

    const ok = await sendLoginOtp(false)
    if (!mountedRef.current) return
    if (ok) {
      setOtpCode('')
      setAuthStep('otp')
    }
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
    setAuthStep('password')
  }

  const handleSwitchBackToOtp = async () => {
    if (submitting || submitInFlightRef.current || resending) return
    if (!isValidAccountEmail(normalizedEmail)) {
      setAuthStep('email')
      return
    }
    setErrorMessage(null)
    if (loginOtpStatus.hasSent) {
      setInfoMessage(`Enter the 6-digit code sent to ${normalizedEmail}.`)
      setOtpCode('')
      setAuthStep('otp')
      return
    }
    const ok = await sendLoginOtp(false)
    if (!mountedRef.current) return
    if (ok) {
      setOtpCode('')
      setAuthStep('otp')
    }
  }

  const handleChangeEmail = () => {
    if (submitting || submitInFlightRef.current) return
    setAuthStep('email')
    setOtpCode('')
    setPassword('')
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
        onClick={() => onClose(true)}
        className="fixed inset-0 z-[46] bg-[#0B0B0B]/45 md:hidden d4u-overlay-animate"
      />

      {/* Anchored Layout 3 Card directly above centered Message medallion */}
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
          data-active-tab={activeTab}
          data-auth-step={activeTab === 'signin' ? authStep : undefined}
          className="pointer-events-auto relative mx-auto w-full max-w-[396px] rounded-2xl border border-[#E5E2DC] bg-white text-[#0B0B0B] shadow-[0_14px_34px_rgba(11,11,11,0.22)]"
        >
          {/* Crisp centered downward pointer anchored toward Message medallion */}
          <span
            aria-hidden="true"
            data-testid="mobile-message-sheet-pointer"
            className="pointer-events-none absolute left-1/2 -bottom-[6px] h-[12px] w-[12px] -translate-x-1/2 rotate-45 border-r border-b border-[#E5E2DC] bg-white"
          />

          <div className="max-h-[min(74dvh,calc(100dvh-134px))] overflow-y-auto overscroll-contain rounded-2xl bg-white p-3.5">
            {/* Compact Card Header */}
            <div className="flex items-center justify-between gap-2">
              <h2
                id={titleId}
                className="m-0 text-[15px] font-bold leading-tight tracking-[-0.015em] text-[#0B0B0B]"
              >
                Message
              </h2>
              <button
                type="button"
                onClick={() => onClose(true)}
                aria-label="Close message menu"
                data-testid="mobile-message-sheet-close"
                className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[#E5E2DC] bg-[#F7F6F3] text-[#0B0B0B] transition-colors hover:bg-[#EFECE6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" strokeWidth={2.2} aria-hidden="true" />
              </button>
            </div>

            {/* Single-Row Segmented Pill Switcher */}
            <div
              role="tablist"
              aria-label="Message options"
              data-testid="mobile-message-sheet-tabs"
              className="mt-2.5 grid grid-cols-2 gap-1 rounded-full border border-[#E5E2DC] bg-[#F4F2EE] p-[3px]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'contact'}
                aria-controls={contactPanelId}
                data-testid="mobile-message-tab-contact"
                onClick={() => setActiveTab('contact')}
                className={`h-[32px] rounded-full text-[12px] leading-none transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] ${
                  activeTab === 'contact'
                    ? 'bg-[#0B0B0B] font-bold text-white shadow-[0_1px_3px_rgba(11,11,11,0.16)]'
                    : 'bg-transparent font-semibold text-[#6E6A63] hover:text-[#0B0B0B]'
                }`}
              >
                Contact us
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'signin'}
                aria-controls={signinPanelId}
                data-testid="mobile-message-tab-signin"
                onClick={() => setActiveTab('signin')}
                className={`h-[32px] rounded-full text-[12px] leading-none transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] ${
                  activeTab === 'signin'
                    ? 'bg-[#0B0B0B] font-bold text-white shadow-[0_1px_3px_rgba(11,11,11,0.16)]'
                    : 'bg-transparent font-semibold text-[#6E6A63] hover:text-[#0B0B0B]'
                }`}
              >
                Sign in · History
              </button>
            </div>

            {/* TAB 1: Contact us (Live ContactChannelsProvider + Item 419 + Item 455 tracking) */}
            {activeTab === 'contact' ? (
              <div
                id={contactPanelId}
                role="tabpanel"
                aria-label="Contact us"
                data-testid="mobile-message-contact-panel"
                className="mt-3"
              >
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
                                    placement: 'floating_contact_widget',
                                    channel: 'live_chat',
                                    pageType: 'floating_contact_widget',
                                  })
                                  onClose(false)
                                }
                              }}
                              data-contact-channel-action="true"
                              data-contact-channel-id="live_chat"
                              data-testid="mobile-message-channel-live-chat"
                              className="group flex w-full items-center gap-3 rounded-xl border border-[#ECEAE4] bg-white px-3 py-2.5 text-left transition-colors hover:bg-[#F7F6F3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer"
                            >
                              <span className="relative inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-[#0B0B0B] text-white">
                                <MessageSquare
                                  aria-hidden="true"
                                  className="h-[17px] w-[17px]"
                                  strokeWidth={1.9}
                                />
                                <span
                                  aria-hidden="true"
                                  className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-[#16A34A]"
                                />
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="flex items-center gap-1.5">
                                  <span className="block text-[13.5px] font-bold leading-tight text-[#0B0B0B]">
                                    Live Chat
                                  </span>
                                  {unreadCount > 0 ? (
                                    <span
                                      aria-label={`${unreadCount} unread ${unreadCount === 1 ? 'message' : 'messages'}`}
                                      className="inline-flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-[#0B0B0B] px-1 text-[10px] font-semibold leading-none text-white tabular-nums"
                                    >
                                      {unreadCount > 9 ? '9+' : unreadCount}
                                    </span>
                                  ) : null}
                                </span>
                                <span className="mt-0.5 block truncate text-[11.5px] leading-tight text-[#6E6A63]">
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
                                className="m-0 mt-1.5 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-[11.5px] leading-[1.4] text-[#555555]"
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
                          placement="floating_contact_widget"
                          channel={resolvedChannel.id}
                          pageType="floating_contact_widget"
                          target={resolvedChannel.external ? '_blank' : undefined}
                          rel={
                            resolvedChannel.external
                              ? 'noopener noreferrer'
                              : undefined
                          }
                          data-contact-channel-action="true"
                          data-contact-channel-id={resolvedChannel.id}
                          data-testid={`mobile-message-channel-${resolvedChannel.id}`}
                          className="group flex items-center gap-3 rounded-xl border border-[#ECEAE4] bg-white px-3 py-2.5 text-left no-underline transition-colors hover:bg-[#F7F6F3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B]"
                        >
                          <span className="inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-[#0B0B0B] text-white">
                            <ChannelGlyph id={resolvedChannel.id} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-[13.5px] font-bold leading-tight text-[#0B0B0B]">
                              {getChannelDisplayLabel(resolvedChannel)}
                            </span>
                            <span className="mt-0.5 block truncate text-[11.5px] leading-tight text-[#6E6A63] tabular-nums">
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
                    className="rounded-xl border border-[#ECEAE4] bg-[#F7F6F3] px-3.5 py-3 text-[12.5px] leading-relaxed text-[#555555]"
                  >
                    Direct quick options are currently unavailable. Visit our
                    Contact page to reach our concierge.
                  </div>
                )}

                {/* Warm-Stone Sign-In History Prompt Strip */}
                <button
                  type="button"
                  data-testid="mobile-message-prompt-signin"
                  onClick={() => setActiveTab('signin')}
                  className="mt-2.5 flex w-full items-center justify-between gap-2.5 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2.5 text-left transition-colors hover:border-[#D4CFC7] hover:bg-[#F2EFEA] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B0B0B] cursor-pointer"
                >
                  <span className="min-w-0">
                    <span className="block text-[12.5px] font-semibold leading-tight text-[#0B0B0B]">
                      View past chat history
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-tight text-[#6E6A63]">
                      Sign in with your email code
                    </span>
                  </span>
                  <span className="inline-flex shrink-0 items-center justify-center rounded-full bg-[#0B0B0B] px-3 py-1.5 text-[11.5px] font-bold leading-none text-white">
                    Sign in
                  </span>
                </button>

                {/* More Contact Options & SMS Consent */}
                <div className="mt-2.5 border-t border-[#F0EEEA] pt-2 text-center">
                  <Link
                    href="/contact"
                    prefetch={false}
                    data-testid="mobile-message-more-options"
                    onClick={() => {
                      if (quickEntries.length > 0) {
                        trackOpenContactWidget('more_options')
                      }
                      onClose(false)
                    }}
                    className="inline-flex items-center justify-center gap-1 py-1 text-[12.5px] font-semibold text-[#3E3B36] no-underline transition-colors hover:text-[#0B0B0B]"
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
                      onClick={() => onClose(false)}
                      className="inline-block text-[11px] text-[#8C8881] no-underline transition-colors hover:text-[#0B0B0B]"
                    >
                      SMS Opt-in &amp; Consent
                    </Link>
                  </div>
                </div>
              </div>
            ) : (
              /* TAB 2: Sign in · History (In-place 2-step Email-First OTP / Password / Google) */
              <div
                id={signinPanelId}
                role="tabpanel"
                aria-label="Sign in to view chat history"
                data-testid="mobile-message-signin-panel"
                className="mt-3 space-y-3"
              >
                {infoMessage ? (
                  <p
                    role="status"
                    data-testid="mobile-message-auth-info"
                    className="m-0 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-[12px] leading-snug text-[#3E3B36]"
                  >
                    {infoMessage}
                  </p>
                ) : null}

                {errorMessage ? (
                  <p
                    role="alert"
                    data-testid="mobile-message-auth-error"
                    className="m-0 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-[12px] font-medium leading-snug text-[#B91C1C]"
                  >
                    {errorMessage}
                  </p>
                ) : null}

                {/* STEP 1: Email Entry */}
                {authStep === 'email' ? (
                  <div className="space-y-3">
                    <div className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-3 space-y-2.5">
                      <div>
                        <p className="m-0 text-[13px] font-bold leading-snug text-[#0B0B0B]">
                          View Your Chat History
                        </p>
                        <p className="m-0 mt-0.5 text-[11.5px] leading-snug text-[#6E6A63]">
                          Enter the email you used with 365D4U to get a 6-digit
                          sign-in code.
                        </p>
                      </div>

                      <form
                        onSubmit={handleEmailContinue}
                        className="space-y-2.5"
                        noValidate
                      >
                        <div>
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
                            className="h-10 w-full rounded-full border border-[#D9D5CD] bg-white px-3.5 text-[14px] text-[#0B0B0B] placeholder:text-[#8A867E] transition-colors focus:border-[#0B0B0B] focus:outline-none disabled:opacity-60"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={submitting}
                          data-testid="mobile-message-email-continue"
                          className="flex h-10 w-full items-center justify-center rounded-full bg-[#0B0B0B] px-4 text-[13px] font-bold text-white transition-colors hover:bg-[#262626] disabled:opacity-55 cursor-pointer"
                        >
                          {submitting ? 'Sending code…' : 'Continue'}
                        </button>
                      </form>
                    </div>

                    <div className="flex items-center gap-2.5 text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[#8A867E]">
                      <span className="h-px flex-1 bg-[#ECEAE4]" />
                      <span>Or</span>
                      <span className="h-px flex-1 bg-[#ECEAE4]" />
                    </div>

                    <Link
                      href={MOBILE_TABBAR_GOOGLE_LOGIN_HREF}
                      prefetch={false}
                      data-testid="mobile-message-google-link"
                      onClick={() => onClose(false)}
                      className="flex h-10 w-full items-center justify-center gap-2 rounded-full border border-[#D9D5CD] bg-white px-4 text-[13px] font-semibold text-[#0B0B0B] no-underline transition-colors hover:bg-[#F7F6F3]"
                    >
                      <GoogleMarkIcon />
                      <span>Continue with Google</span>
                    </Link>

                    <div className="flex items-center justify-between pt-0.5 text-[11.5px]">
                      <span className="text-[#6E6A63]">
                        New or returning client
                      </span>
                      <button
                        type="button"
                        disabled={submitting}
                        data-testid="mobile-message-switch-password"
                        onClick={handleSwitchToPassword}
                        className="font-semibold text-[#0B0B0B] underline underline-offset-2 hover:opacity-75 disabled:opacity-45 cursor-pointer"
                      >
                        Use password instead
                      </button>
                    </div>
                  </div>
                ) : null}

                {/* STEP 2A: In-Place 6-Digit Email OTP Verification */}
                {authStep === 'otp' ? (
                  <form onSubmit={handleVerifyOtp} className="space-y-3" noValidate>
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-[12px]">
                      <span className="truncate font-semibold text-[#0B0B0B]">
                        {normalizedEmail}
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

                    <div className="space-y-1.5">
                      <label
                        htmlFor={otpInputId}
                        className="block text-[12px] font-bold text-[#0B0B0B]"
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
                        className="h-11 w-full rounded-xl border border-[#D4D0C8] bg-[#FAF9F6] px-3 text-center font-mono text-[20px] font-bold tracking-[0.42em] text-[#0B0B0B] placeholder:text-[#BDB8AE] tabular-nums focus:border-[#0B0B0B] focus:bg-white focus:outline-none disabled:opacity-60"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={submitting || otpCode.length !== 6}
                      data-testid="mobile-message-verify-otp"
                      className="flex h-10 w-full items-center justify-center rounded-full bg-[#0B0B0B] px-4 text-[13px] font-bold text-white transition-colors hover:bg-[#262626] disabled:opacity-45 cursor-pointer"
                    >
                      {submitting ? 'Verifying…' : 'Verify & Open Messages'}
                    </button>

                    <div className="flex items-center justify-between gap-2 pt-0.5 text-[11.5px]">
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
                    className="space-y-3"
                    noValidate
                  >
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-[12px]">
                      <span className="truncate font-semibold text-[#0B0B0B]">
                        {normalizedEmail}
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

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label
                          htmlFor={passwordInputId}
                          className="block text-[12px] font-bold text-[#0B0B0B]"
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
                        className="h-10 w-full rounded-xl border border-[#D4D0C8] bg-white px-3.5 text-[14px] text-[#0B0B0B] placeholder:text-[#8A867E] focus:border-[#0B0B0B] focus:outline-none disabled:opacity-60"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={submitting}
                      data-testid="mobile-message-password-submit"
                      className="flex h-10 w-full items-center justify-center rounded-full bg-[#0B0B0B] px-4 text-[13px] font-bold text-white transition-colors hover:bg-[#262626] disabled:opacity-55 cursor-pointer"
                    >
                      {submitting ? 'Signing in…' : 'Sign in & Open Messages'}
                    </button>

                    <div className="flex items-center justify-between gap-2 pt-0.5 text-[11.5px]">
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
                        onClick={() => onClose(false)}
                        className="text-[#6E6A63] underline underline-offset-2 hover:text-[#0B0B0B]"
                      >
                        Forgot password?
                      </Link>
                    </div>
                  </form>
                ) : null}
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  )
}
