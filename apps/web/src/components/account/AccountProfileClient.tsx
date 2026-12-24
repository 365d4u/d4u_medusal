'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  describeAccountError,
  logoutAccount,
  normalizeOtpCode,
  requestSetPasswordOtp,
  updateAccountPassword,
  updateAccountProfile,
  validateAccountPassword,
} from '@/lib/account-api'
import { StoreApiError } from '@/lib/store-api'
import { AccountShell, type AccountShellContext } from './AccountShell'
import { PasswordRequirementsChecklist } from './PasswordRequirementsChecklist'
import { useCart } from '@/components/cart/CartProvider'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Input } from '@/components/ui/Input'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

function describeAllDevicesSignOutFailure(res: {
  status?: number
  code?: string
}): string {
  if (res.status === 429) {
    return 'Too many sign-out requests right now. Please wait a moment and try again.'
  }
  if (res.status === 504 || res.code === 'UPSTREAM_TIMEOUT') {
    return 'Sign-out timed out before your other devices could be signed out. Your current session is still active—please try again.'
  }
  if (res.status === 503 || res.code === 'ACCOUNT_UNAVAILABLE') {
    return 'Our account service is temporarily unavailable. Your current session is still active—please try again in a moment.'
  }
  return 'We couldn’t sign out your other devices right now. Your current session is still active—please try again.'
}

function ProfileSecurityContent({ ctx }: { ctx: AccountShellContext }) {
  const { customer, setCustomer, refreshSession, redirectToLogin, signOutThisDevice } = ctx
  const { clearCartLocal } = useCart()

  // Profile fields
  const [firstName, setFirstName] = useState(customer.first_name ?? '')
  const [lastName, setLastName] = useState(customer.last_name ?? '')
  const [phone, setPhone] = useState(customer.phone ?? '')
  const [savingProfile, setSavingProfile] = useState(false)
  const [profileError, setProfileError] = useState<string | null>(null)
  const [profileSuccess, setProfileSuccess] = useState<string | null>(null)

  // Password management fields
  const [currentPassword, setCurrentPassword] = useState('')
  const [setPasswordOtp, setSetPasswordOtp] = useState('')
  const [otpSent, setOtpSent] = useState(false)
  const [otpCooldown, setOtpCooldown] = useState(0)
  const [sendingOtp, setSendingOtp] = useState(false)
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPasswords, setShowPasswords] = useState(false)
  const [savingPassword, setSavingPassword] = useState(false)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [passwordNeedsEmailVerification, setPasswordNeedsEmailVerification] =
    useState(false)
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null)

  // Sessions & logout controls
  const [confirmLogoutAll, setConfirmLogoutAll] = useState(false)
  const [loggingOutThis, setLoggingOutThis] = useState(false)
  const [loggingOutAll, setLoggingOutAll] = useState(false)
  const [sessionError, setSessionError] = useState<string | null>(null)
  const [sessionLocalClearedAction, setSessionLocalClearedAction] = useState<
    null | 'reauth_all_devices' | 'continue_login' | 'already_signed_out'
  >(null)

  const mountedRef = useRef(true)
  const activeCustomerIdRef = useRef(customer.id)
  const identityVersionRef = useRef(0)
  const profileSaveSeqRef = useRef(0)
  const passwordOtpSeqRef = useRef(0)
  const passwordUpdateSeqRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      identityVersionRef.current += 1
    }
  }, [])

  useEffect(() => {
    activeCustomerIdRef.current = customer.id
    identityVersionRef.current += 1
    setFirstName(customer.first_name ?? '')
    setLastName(customer.last_name ?? '')
    setPhone(customer.phone ?? '')
    setProfileError(null)
    setProfileSuccess(null)
    setCurrentPassword('')
    setSetPasswordOtp('')
    setOtpSent(false)
    setOtpCooldown(0)
    setNewPassword('')
    setConfirmPassword('')
    setShowPasswords(false)
    setPasswordError(null)
    setPasswordNeedsEmailVerification(false)
    setPasswordSuccess(null)
    setConfirmLogoutAll(false)
    setSessionError(null)
    setSessionLocalClearedAction(null)
  }, [customer.id])

  useEffect(() => {
    setFirstName(customer.first_name ?? '')
    setLastName(customer.last_name ?? '')
    setPhone(customer.phone ?? '')
  }, [customer.first_name, customer.last_name, customer.phone])

  useEffect(() => {
    if (otpCooldown <= 0) return
    const timer = window.setInterval(() => {
      setOtpCooldown((prev) => (prev <= 1 ? 0 : prev - 1))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [otpCooldown])

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault()
    if (savingProfile) return

    setProfileError(null)
    setProfileSuccess(null)

    const payload: { first_name?: string; last_name?: string; phone?: string } = {}
    const cleanFirst = firstName.trim()
    const cleanLast = lastName.trim()
    const cleanPhone = phone.trim()

    if (cleanFirst && cleanFirst !== (customer.first_name ?? '')) {
      payload.first_name = cleanFirst
    }
    if (cleanLast && cleanLast !== (customer.last_name ?? '')) {
      payload.last_name = cleanLast
    }
    if (cleanPhone && cleanPhone !== (customer.phone ?? '')) {
      payload.phone = cleanPhone
    }

    if (Object.keys(payload).length === 0) {
      if (
        (customer.first_name && !cleanFirst) ||
        (customer.last_name && !cleanLast) ||
        (customer.phone && !cleanPhone)
      ) {
        setProfileError(
          'Profile fields cannot be cleared to blank. Enter an updated value to save.'
        )
      } else {
        setProfileSuccess('Your profile is already up to date.')
      }
      return
    }

    const identityVersion = identityVersionRef.current
    const seq = ++profileSaveSeqRef.current
    const requestCustomerId = activeCustomerIdRef.current
    const isStale = () =>
      !mountedRef.current ||
      identityVersionRef.current !== identityVersion ||
      profileSaveSeqRef.current !== seq ||
      activeCustomerIdRef.current !== requestCustomerId
    setSavingProfile(true)
    try {
      const updated = await updateAccountProfile(payload)
      if (isStale()) {
        return
      }
      setCustomer(updated)
      setProfileSuccess('Profile details saved.')
    } catch (err) {
      if (isStale()) {
        return
      }
      if (err instanceof StoreApiError && err.status === 401) {
        redirectToLogin('expired')
        return
      }
      setProfileError(describeAccountError(err))
    } finally {
      if (!isStale()) {
        setSavingProfile(false)
      }
    }
  }

  const handleSendSetPasswordOtp = async () => {
    if (sendingOtp || otpCooldown > 0) return
    const identityVersion = identityVersionRef.current
    const seq = ++passwordOtpSeqRef.current
    const requestCustomerId = activeCustomerIdRef.current
    const isStale = () =>
      !mountedRef.current ||
      identityVersionRef.current !== identityVersion ||
      passwordOtpSeqRef.current !== seq ||
      activeCustomerIdRef.current !== requestCustomerId
    setSendingOtp(true)
    setPasswordError(null)
    setPasswordNeedsEmailVerification(false)
    setPasswordSuccess(null)
    try {
      const receipt = await requestSetPasswordOtp()
      if (isStale()) {
        return
      }
      setOtpSent(true)
      setOtpCooldown(receipt.cooldown_seconds || 60)
      setPasswordSuccess(
        `We sent a 6-digit verification code to ${customer.email}.`
      )
    } catch (err) {
      if (isStale()) {
        return
      }
      if (err instanceof StoreApiError && err.status === 401) {
        redirectToLogin('expired')
        return
      }
      if (
        err instanceof StoreApiError &&
        err.status === 429 &&
        typeof err.retryAfterSeconds === 'number' &&
        err.retryAfterSeconds > 0
      ) {
        setOtpCooldown(err.retryAfterSeconds)
      }
      setPasswordError(describeAccountError(err))
    } finally {
      if (!isStale()) {
        setSendingOtp(false)
      }
    }
  }

  const handleUpdatePassword = async (e: FormEvent) => {
    e.preventDefault()
    if (savingPassword) return

    setPasswordError(null)
    setPasswordNeedsEmailVerification(false)
    setPasswordSuccess(null)

    const pwCheck = validateAccountPassword(newPassword)
    if (!pwCheck.valid) {
      setPasswordError(pwCheck.message || 'Please choose a stronger password.')
      return
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('New password and confirmation do not match.')
      return
    }

    if (customer.has_password) {
      if (!currentPassword) {
        setPasswordError('Enter your current password to continue.')
        return
      }
    } else {
      const cleanCode = normalizeOtpCode(setPasswordOtp)
      if (cleanCode.length !== 6) {
        setPasswordError(
          'Enter the 6-digit verification code sent to your email.'
        )
        return
      }
    }

    const identityVersion = identityVersionRef.current
    const seq = ++passwordUpdateSeqRef.current
    const requestCustomerId = activeCustomerIdRef.current
    const isStale = () =>
      !mountedRef.current ||
      identityVersionRef.current !== identityVersion ||
      passwordUpdateSeqRef.current !== seq ||
      activeCustomerIdRef.current !== requestCustomerId
    setSavingPassword(true)
    try {
      const res = customer.has_password
        ? await updateAccountPassword({
            current_password: currentPassword,
            new_password: newPassword,
          })
        : await updateAccountPassword({
            code: normalizeOtpCode(setPasswordOtp),
            new_password: newPassword,
          })
      if (isStale()) {
        return
      }

      setCurrentPassword('')
      setSetPasswordOtp('')
      setNewPassword('')
      setConfirmPassword('')
      setOtpSent(false)

      const revokedText =
        res.revoked_count > 0
          ? ` This device stays signed in, and ${res.revoked_count} other device${res.revoked_count === 1 ? '' : 's'} ${res.revoked_count === 1 ? 'was' : 'were'} signed out.`
          : ' This device remains signed in.'

      setPasswordSuccess(
        customer.has_password
          ? `Password updated.${revokedText}`
          : `Password set on your account.${revokedText}`
      )
      await refreshSession()
    } catch (err) {
      if (isStale()) {
        return
      }
      if (err instanceof StoreApiError) {
        if (err.status === 401) {
          if (err.code === 'INVALID_CREDENTIALS') {
            setPasswordError(
              customer.has_password
                ? 'Current password is incorrect. Please try again.'
                : describeAccountError(err)
            )
            return
          }
          if (err.code === 'INVALID_OR_EXPIRED_CODE') {
            setPasswordError(describeAccountError(err))
            return
          }
          redirectToLogin('expired')
          return
        }
        if (err.code === 'PASSWORD_EMAIL_VERIFICATION_REQUIRED') {
          setPasswordNeedsEmailVerification(true)
          setPasswordError(
            'Your current password was created before email verification. Please sign out and use "Forgot password?" or sign in with a 6-digit email verification code to set a verified password.'
          )
          return
        }
        if (err.code === 'IDENTITY_CONFLICT') {
          setPasswordError(
            `We found a conflict with multiple account records for this email. Please contact ${SITE_CONTACT_CONFIG.email.displayValue} for assistance.`
          )
          return
        }
      }
      setPasswordError(describeAccountError(err))
    } finally {
      if (!isStale()) {
        setSavingPassword(false)
      }
    }
  }

  const handleSignOutThisDevice = async () => {
    if (loggingOutThis || loggingOutAll) return
    if (signOutThisDevice) {
      await signOutThisDevice()
      return
    }
    const requestCustomerId = activeCustomerIdRef.current
    setLoggingOutThis(true)
    setSessionError(null)
    setSessionLocalClearedAction(null)
    try {
      const res = await logoutAccount({ all_devices: false })
      if (!mountedRef.current || activeCustomerIdRef.current !== requestCustomerId) return
      if (res.ok && res.remote_revoked) {
        clearCartLocal()
        redirectToLogin('signed_out')
        return
      }
      if (res.ok && res.already_signed_out) {
        clearCartLocal()
        setSessionLocalClearedAction('already_signed_out')
        setSessionError('You’re already signed out on this browser.')
        setLoggingOutThis(false)
        return
      }
      if (res.local_cleared) {
        clearCartLocal()
        setSessionLocalClearedAction('continue_login')
        setSessionError(
          'Signed out on this browser. We couldn’t confirm whether your other devices were signed out.'
        )
        setLoggingOutThis(false)
        return
      }
      setSessionError('Unable to sign out right now. Please try again.')
      setLoggingOutThis(false)
    } catch (err) {
      if (!mountedRef.current || activeCustomerIdRef.current !== requestCustomerId) return
      setSessionError(describeAccountError(err))
      setLoggingOutThis(false)
    }
  }

  const handleSignOutAllDevices = async () => {
    if (loggingOutAll || loggingOutThis) return
    const requestCustomerId = activeCustomerIdRef.current
    setLoggingOutAll(true)
    setSessionError(null)
    setSessionLocalClearedAction(null)
    try {
      const res = await logoutAccount({ all_devices: true })
      if (!mountedRef.current || activeCustomerIdRef.current !== requestCustomerId) return
      if (res.ok && res.remote_revoked) {
        clearCartLocal()
        redirectToLogin('signed_out')
        return
      }
      if (res.local_cleared || res.code === 'SESSION_REVOKED') {
        clearCartLocal()
        setSessionLocalClearedAction('reauth_all_devices')
        setSessionError(
          'Your sign-in expired before other devices could be signed out. Please sign in again and retry "Sign out of all devices".'
        )
        setLoggingOutAll(false)
        return
      }
      setSessionError(describeAllDevicesSignOutFailure(res))
      setLoggingOutAll(false)
    } catch (err) {
      if (!mountedRef.current || activeCustomerIdRef.current !== requestCustomerId) return
      setSessionError(describeAccountError(err))
      setLoggingOutAll(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="border-b border-[#E5E5E5] pb-6 space-y-1.5">
        <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-[#C9A96E]">
          Account Settings
        </p>
        <h1 className="font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0D0D0D]">
          Profile &amp; Security
        </h1>
        <p className="text-sm text-[#595959]">
          Manage your client details, password credentials, and active device sessions.
        </p>
      </div>

      {/* 1. Personal Details */}
      <Card padding="lg" className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#E5E5E5] pb-4">
          <div>
            <h2 className="font-serif-luxury text-xl font-semibold text-[#0D0D0D]">
              Personal Details
            </h2>
            <p className="text-xs text-[#595959] mt-0.5">
              Used for your studio commissions and delivery notifications.
            </p>
          </div>
          {customer.linked_providers.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {customer.linked_providers.map((provider) => (
                <Badge key={provider} variant="neutral">
                  Linked: {provider === 'google' ? 'Google' : 'Apple'}
                </Badge>
              ))}
            </div>
          ) : null}
        </div>

        {profileSuccess ? <Alert variant="success">{profileSuccess}</Alert> : null}
        {profileError ? <Alert variant="danger">{profileError}</Alert> : null}

        <form onSubmit={handleSaveProfile} className="space-y-4">
          <Input
            id="profile-email"
            label="Email Address"
            type="email"
            value={customer.email}
            disabled
            hint="Your primary sign-in email is managed securely and cannot be edited inline."
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              id="profile-first-name"
              label="First Name"
              autoComplete="given-name"
              maxLength={100}
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              disabled={savingProfile}
            />
            <Input
              id="profile-last-name"
              label="Last Name"
              autoComplete="family-name"
              maxLength={100}
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              disabled={savingProfile}
            />
          </div>

          <Input
            id="profile-phone"
            label="Phone Number"
            type="tel"
            autoComplete="tel"
            maxLength={40}
            placeholder="+1 (212) 555-0194"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            disabled={savingProfile}
          />

          <div className="pt-1">
            <Button
              type="submit"
              variant="primary"
              size="md"
              loading={savingProfile}
              className="bg-[#0D0D0D] hover:bg-[#262626]"
            >
              {savingProfile ? 'Saving…' : 'Save Profile'}
            </Button>
          </div>
        </form>
      </Card>

      {/* 2. Password Management (branches cleanly on has_password) */}
      <Card padding="lg" className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#E5E5E5] pb-4">
          <div>
            <h2 className="font-serif-luxury text-xl font-semibold text-[#0D0D0D]">
              {customer.has_password ? 'Change Password' : 'Set a Password'}
            </h2>
            <p className="text-xs text-[#595959] mt-0.5">
              {customer.has_password
                ? 'Updating your password keeps this device signed in and signs out all other devices.'
                : 'Add an optional password to sign in without an email code. Verify your email first.'}
            </p>
          </div>
          <Badge variant={customer.has_password ? 'success' : 'neutral'}>
            {customer.has_password ? 'Password Active' : 'Passwordless'}
          </Badge>
        </div>

        {passwordSuccess ? (
          <Alert variant="success">{passwordSuccess}</Alert>
        ) : null}
        {passwordError ? (
          <Alert
            variant="danger"
            action={
              passwordNeedsEmailVerification ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleSignOutThisDevice()}
                >
                  Sign out to verify email
                </Button>
              ) : undefined
            }
          >
            {passwordError}
          </Alert>
        ) : null}

        {!customer.has_password ? (
          <div className="rounded-xl border border-[#E5E5E5] bg-[#F7F7F7] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-[#0D0D0D]">
                Step 1 · Verify your email
              </p>
              <p className="text-xs text-[#595959]">
                Send a 6-digit confirmation code to {customer.email}.
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={sendingOtp}
              disabled={otpCooldown > 0}
              onClick={() => void handleSendSetPasswordOtp()}
              className="shrink-0"
            >
              {otpCooldown > 0
                ? `Resend in ${otpCooldown}s`
                : otpSent
                  ? 'Resend 6-digit code'
                  : 'Send 6-digit verification code'}
            </Button>
          </div>
        ) : null}

        <form onSubmit={handleUpdatePassword} className="space-y-4">
          {customer.has_password ? (
            <Input
              id="current-password"
              label="Current Password"
              type={showPasswords ? 'text' : 'password'}
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              disabled={savingPassword}
            />
          ) : (
            <Input
              id="set-password-otp"
              label="6-Digit Verification Code"
              type="text"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              autoComplete="one-time-code"
              placeholder="000000"
              value={setPasswordOtp}
              onChange={(e) =>
                setSetPasswordOtp(normalizeOtpCode(e.target.value))
              }
              disabled={savingPassword}
              className="font-mono tracking-[0.28em]"
            />
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="new-password"
                className="block text-xs font-medium text-[#111111]"
              >
                New Password
              </label>
              <button
                type="button"
                onClick={() => setShowPasswords((prev) => !prev)}
                className="text-[11px] font-medium text-[#595959] hover:text-[#0D0D0D] cursor-pointer"
              >
                {showPasswords ? 'Hide passwords' : 'Show passwords'}
              </button>
            </div>
            <Input
              id="new-password"
              type={showPasswords ? 'text' : 'password'}
              autoComplete="new-password"
              required
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="At least 8 characters with letters & numbers"
              disabled={savingPassword}
            />
            <PasswordRequirementsChecklist password={newPassword} />
          </div>

          <Input
            id="confirm-new-password"
            label="Confirm New Password"
            type={showPasswords ? 'text' : 'password'}
            autoComplete="new-password"
            required
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            disabled={savingPassword}
          />

          <div className="pt-1">
            <Button
              type="submit"
              variant="primary"
              size="md"
              loading={savingPassword}
              className="bg-[#0D0D0D] hover:bg-[#262626]"
            >
              {savingPassword
                ? 'Updating…'
                : customer.has_password
                  ? 'Update Password'
                  : 'Set Password'}
            </Button>
          </div>
        </form>
      </Card>

      {/* 3. Active Sessions */}
      <Card padding="lg" className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#E5E5E5] pb-4">
          <div>
            <h2 className="font-serif-luxury text-xl font-semibold text-[#0D0D0D]">
              Active Sessions
            </h2>
            <p className="text-xs text-[#595959] mt-0.5">
              Active sessions remain signed in for up to 30 days unless you sign out.
            </p>
          </div>
          <Badge variant="dark" className="tabular-nums">
            {customer.active_session_count} Active{' '}
            {customer.active_session_count === 1 ? 'Session' : 'Sessions'}
          </Badge>
        </div>

        {sessionError ? (
          <Alert
            variant={
              sessionLocalClearedAction === 'continue_login' ||
              sessionLocalClearedAction === 'already_signed_out'
                ? 'warning'
                : 'danger'
            }
            action={
              sessionLocalClearedAction ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    redirectToLogin(
                      sessionLocalClearedAction === 'continue_login'
                        ? 'local_only'
                        : sessionLocalClearedAction === 'already_signed_out'
                          ? 'already_signed_out'
                          : 'expired'
                    )
                  }
                >
                  {sessionLocalClearedAction === 'reauth_all_devices'
                    ? 'Sign in again'
                    : 'Continue to Sign In'}
                </Button>
              ) : undefined
            }
          >
            {sessionError}
          </Alert>
        ) : null}

        <div className="flex flex-col sm:flex-row flex-wrap items-start sm:items-center gap-3">
          <Button
            type="button"
            variant="secondary"
            size="md"
            loading={loggingOutThis}
            disabled={loggingOutAll}
            onClick={() => void handleSignOutThisDevice()}
          >
            Sign out of this device
          </Button>

          {!confirmLogoutAll ? (
            <Button
              type="button"
              variant="ghost"
              size="md"
              disabled={loggingOutThis || loggingOutAll}
              onClick={() => setConfirmLogoutAll(true)}
              className="text-[#B91C1C] hover:text-[#991B1B] hover:bg-[#FEF2F2]"
            >
              Sign out of all devices
            </Button>
          ) : (
            <div className="w-full rounded-xl border border-[#B91C1C]/25 bg-[#FEF2F2] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-xs text-[#991B1B] leading-relaxed">
                This will immediately sign out all{' '}
                <strong className="tabular-nums">
                  {customer.active_session_count}
                </strong>{' '}
                signed-in session{customer.active_session_count === 1 ? '' : 's'},
                including this browser. You will need to sign in again.
              </p>
              <div className="flex items-center gap-2 shrink-0">
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  loading={loggingOutAll}
                  onClick={() => void handleSignOutAllDevices()}
                >
                  Confirm Sign Out All
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={loggingOutAll}
                  onClick={() => setConfirmLogoutAll(false)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </div>
      </Card>
    </div>
  )
}

export function AccountProfileClient() {
  return (
    <AccountShell activeTab="profile" hideMobileChrome>
      {(ctx) => (
        <div className="max-md:px-4 max-md:pt-5 max-md:pb-[calc(116px+env(safe-area-inset-bottom,0px))]">
          <ProfileSecurityContent ctx={ctx} />
        </div>
      )}
    </AccountShell>
  )
}
