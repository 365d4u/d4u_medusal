import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  resolveLoginNotice,
  shouldDisplayAuthCardNotice,
  stripLoginReasonFromUrl,
  type AuthCardStep,
} from '../src/lib/login-notice.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')

describe('Item 171: Login sign-out notice tone, step dismissal, and one-time URL consumption', () => {
  it('resolves signed_out to calm info variant with natural copy and keeps warning for expired/local_only/already_signed_out', () => {
    const signedOut = resolveLoginNotice('signed_out')
    assert.deepEqual(signedOut, {
      message: 'You’ve been signed out.',
      variant: 'info',
    })

    const expired = resolveLoginNotice('expired')
    assert.equal(expired?.variant, 'warning')
    assert.match(expired?.message ?? '', /session has expired/i)

    const localOnly = resolveLoginNotice('local_only')
    assert.equal(localOnly?.variant, 'warning')
    assert.match(localOnly?.message ?? '', /Signed out on this browser/i)
    assert.doesNotMatch(localOnly?.message ?? '', /revocation|payload|HttpOnly|\bBFF\b|\bJWT\b/i)

    const alreadySignedOut = resolveLoginNotice('already_signed_out')
    assert.equal(alreadySignedOut?.variant, 'warning')
    assert.match(alreadySignedOut?.message ?? '', /already signed out on this browser/i)
    assert.doesNotMatch(alreadySignedOut?.message ?? '', /revocation|payload|HttpOnly|\bBFF\b|\bJWT\b/i)

    assert.equal(resolveLoginNotice(null), null)
    assert.equal(resolveLoginNotice(undefined), null)
    assert.equal(resolveLoginNotice(''), null)
    assert.equal(resolveLoginNotice('unknown_reason'), null)
  })

  it('displays notice strictly on initial email step and hides it on otp, password, reset, google_verify, or after dismissal', () => {
    assert.equal(
      shouldDisplayAuthCardNotice({
        step: 'email',
        notice: 'You’ve been signed out.',
        dismissed: false,
      }),
      true
    )

    const hiddenSteps: AuthCardStep[] = [
      'otp',
      'password',
      'reset',
      'google_verify',
    ]
    for (const step of hiddenSteps) {
      assert.equal(
        shouldDisplayAuthCardNotice({
          step,
          notice: 'You’ve been signed out.',
          dismissed: false,
        }),
        false,
        `notice must stay hidden on "${step}" step`
      )
    }

    assert.equal(
      shouldDisplayAuthCardNotice({
        step: 'email',
        notice: 'You’ve been signed out.',
        dismissed: true,
      }),
      false,
      'notice must stay hidden once dismissed even when returning to email step'
    )

    assert.equal(
      shouldDisplayAuthCardNotice({
        step: 'email',
        notice: '   ',
        dismissed: false,
      }),
      false
    )
    assert.equal(
      shouldDisplayAuthCardNotice({
        step: 'email',
        notice: null,
        dismissed: false,
      }),
      false
    )
  })

  it('strips only the one-time reason query parameter while preserving next, redirect, returnTo, mode, and hash', () => {
    assert.equal(
      stripLoginReasonFromUrl('https://www.365d4u.com/account/login?reason=signed_out'),
      '/account/login'
    )

    const preservedNextAndMode = stripLoginReasonFromUrl(
      'https://www.365d4u.com/account/login?reason=signed_out&next=%2Faccount%2Forders&mode=reset#top'
    )
    assert.ok(preservedNextAndMode)
    const parsedA = new URL(preservedNextAndMode, 'https://www.365d4u.com')
    assert.equal(parsedA.pathname, '/account/login')
    assert.equal(parsedA.searchParams.has('reason'), false)
    assert.equal(parsedA.searchParams.get('next'), '/account/orders')
    assert.equal(parsedA.searchParams.get('mode'), 'reset')
    assert.equal(parsedA.hash, '#top')

    const preservedRedirectAndReturnTo = stripLoginReasonFromUrl(
      'http://localhost:3198/account/login?redirect=%2Fcheckout&reason=expired&returnTo=%2Faccount'
    )
    assert.ok(preservedRedirectAndReturnTo)
    const parsedB = new URL(preservedRedirectAndReturnTo, 'http://localhost:3198')
    assert.equal(parsedB.pathname, '/account/login')
    assert.equal(parsedB.searchParams.has('reason'), false)
    assert.equal(parsedB.searchParams.get('redirect'), '/checkout')
    assert.equal(parsedB.searchParams.get('returnTo'), '/account')

    // Empty reason parameter is still cleaned
    assert.equal(
      stripLoginReasonFromUrl('http://localhost:3198/account/login?reason=&next=%2Faccount'),
      '/account/login?next=%2Faccount'
    )

    // URL without reason returns null so replaceState is skipped
    assert.equal(
      stripLoginReasonFromUrl('https://www.365d4u.com/account/login?next=%2Faccount&mode=reset'),
      null
    )
    assert.equal(
      stripLoginReasonFromUrl('https://www.365d4u.com/account/login'),
      null
    )
  })

  it('wires AccountLoginClient and EmailFirstAuthCard with one-time URL cleanup, auto-dismissal on auth actions, and zero backdrop-blur', () => {
    const clientSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/AccountLoginClient.tsx'),
      'utf8'
    )
    const cardSrc = readFileSync(
      path.join(WEB_ROOT, 'src/components/account/EmailFirstAuthCard.tsx'),
      'utf8'
    )

    // Old awkward wording removed
    assert.equal(
      clientSrc.includes('You have signed out cleanly.'),
      false,
      'AccountLoginClient must replace legacy signed-out copy'
    )

    // AccountLoginClient stores initial notice in state and consumes ?reason via replaceState
    assert.match(clientSrc, /resolveLoginNotice\(/)
    assert.match(clientSrc, /stripLoginReasonFromUrl\(window\.location\.href\)/)
    assert.match(clientSrc, /window\.history\.replaceState\(/)
    assert.match(clientSrc, /noticeVariant=\{loginNotice\?\.variant \?\? 'warning'\}/)
    assert.match(clientSrc, /onDismissNotice=\{handleDismissNotice\}/)

    // EmailFirstAuthCard respects noticeVariant, step gating, and immediate dismissal on actions
    assert.match(cardSrc, /noticeVariant\?:\s*LoginNoticeVariant/)
    assert.match(cardSrc, /shouldDisplayAuthCardNotice\(/)
    assert.match(cardSrc, /data-testid="auth-notice"/)
    assert.match(cardSrc, /<Alert variant=\{noticeVariant\}>\{notice\}<\/Alert>/)
    assert.match(cardSrc, /if \(step !== 'email'\) \{\s*dismissNotice\(\)/)
    assert.match(cardSrc, /handleContinueEmail[\s\S]{0,160}dismissNotice\(\)/)
    assert.match(cardSrc, /handleDirectPasswordFromEmail[\s\S]{0,140}dismissNotice\(\)/)
    assert.match(cardSrc, /handleDirectCodeFromEmail[\s\S]{0,140}dismissNotice\(\)/)
    assert.match(cardSrc, /handleSwitchToReset[\s\S]{0,160}dismissNotice\(\)/)
    assert.match(cardSrc, /handleGoogleCredential[\s\S]{0,220}dismissNotice\(\)/)

    // Solid-color redline: zero backdrop-blur
    assert.equal(clientSrc.includes('backdrop-blur'), false)
    assert.equal(cardSrc.includes('backdrop-blur'), false)
  })
})
