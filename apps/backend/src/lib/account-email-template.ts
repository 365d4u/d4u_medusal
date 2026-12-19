import type { AccountOtpPurpose } from '../shared/contracts'
import { mailEscape as esc } from './mail-escape'
import { brandEmailLayout, brandFooterText, darkEmailCard, emailIntro, emailNote } from './brand-email-layout'

const copy: Record<AccountOtpPurpose, {
  codeName: string
  action: string
  heading: string
  intro: string
  securityNote: string
}> = {
  login: {
    codeName: 'sign-in',
    action: 'sign in to your 365D4U account',
    heading: 'Your verification code',
    intro: 'Use this one-time code to verify your email and access your 365D4U account.',
    securityNote: 'Never share this code with anyone. Our team will never ask you for your sign-in code. If you didn’t request this email, you can safely ignore it.',
  },
  password_reset: {
    codeName: 'password reset',
    action: 'reset your 365D4U password',
    heading: 'Reset your password',
    intro: 'Use this one-time code to choose a new password for your 365D4U account.',
    securityNote: 'Didn’t request a password reset? You can safely ignore this email—your current password will remain unchanged.',
  },
  set_password: {
    codeName: 'password setup',
    action: 'set a password for your 365D4U account',
    heading: 'Set your account password',
    intro: 'Use this one-time code to add a password to your 365D4U account.',
    securityNote: 'Didn’t request this code? You can safely ignore this email—no password will be added without entering it.',
  },
}

const expiry = 'Expires in 10 minutes · Single-use code'

export function renderAccountEmail(purpose: AccountOtpPurpose, code: string) {
  // Check the decrypted payload before using it in the subject or either body.
  if (typeof code !== 'string' || !/^[0-9]{6}$/.test(code) || typeof purpose !== 'string' || !Object.hasOwn(copy, purpose)) {
    throw new Error('Invalid account email')
  }
  const { codeName, action, heading, intro, securityNote } = copy[purpose]
  const subject = `${code} is your 365D4U ${codeName} code`
  const preheader = `Enter ${code} to ${action}. Valid for 10 minutes.`
  const text = [
    '365D4U', '', heading, intro, '', code, expiry, '', securityNote, '',
    brandFooterText,
  ].join('\n')
  const codeCard = darkEmailCard(`<div class="mail-white" dir="ltr" style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,'Courier New',monospace;font-size:34px;line-height:42px;font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:0.24em;padding-left:0.24em;white-space:nowrap;color:#FFFFFF;-webkit-user-select:all;user-select:all;">${esc(code)}</div>
    <div style="padding-top:8px;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:16px;color:#A1A1AA;">${esc(expiry)}</div>`)
  const html = brandEmailLayout({
    heading, preheader, badge: 'PRIVATE CLIENT', width: 520,
    bodyHtml: emailIntro(heading, intro) + codeCard + emailNote(securityNote),
  })
  return { subject, text, html }
}
