import type { AccountOtpPurpose } from '../shared/contracts'
import { mailEscape as esc } from './mail-escape'

const DEFAULT_EMAIL_BRAND_LOGO_LIGHT_URL = 'https://img.3654u.top/c365/brand/logo-365d4u-light.png'

function emailBrandLogoLightUrl() {
  const value = process.env.EMAIL_BRAND_LOGO_LIGHT_URL
  // Require an explicit HTTPS authority without userinfo before URL parsing can normalize it.
  if (!value || !/^https:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value) || /[\s\x00-\x1f\x7f\\<>"']/.test(value)) {
    return DEFAULT_EMAIL_BRAND_LOGO_LIGHT_URL
  }
  return URL.parse(value)?.href ?? DEFAULT_EMAIL_BRAND_LOGO_LIGHT_URL
}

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
const brand = '365D4U | Custom365D'
const company = 'Masterpiece Innovation Design Co., Limited.'
const help = '365d4u.com & custom365d.com are the same brand · Need help?'
const support = 'support@custom365d.com'
const previewPadding = '\u200C\u00A0'.repeat(90)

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
    `${brand} · ${company}`, `${help} ${support}`,
  ].join('\n')
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <title>${esc(heading)}</title>
  <style>
    :root { color-scheme: light dark; supported-color-schemes: light dark; }
    table { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
    a[x-apple-data-detectors] { color: inherit !important; text-decoration: none !important; }
    /* Keep white type legible when Gmail inverts text on a dark background. */
    u + .otp-body .otp-header { background-image: linear-gradient(#0B0B0D,#0B0B0D); }
    u + .otp-body .otp-box { background-image: linear-gradient(#111111,#111111); }
    u + .otp-body .gmail-screen { background: #000000; mix-blend-mode: screen; }
    u + .otp-body .gmail-difference { background: #000000; mix-blend-mode: difference; }
    @media (prefers-color-scheme: dark) {
      .otp-bg { background-color: #121214 !important; }
      .otp-card { background-color: #1B1B1E !important; border-color: #2E2E33 !important; }
      .otp-footer { border-color: #2E2E33 !important; }
      .otp-header, .otp-box { background-color: #0B0B0D !important; }
      u + .otp-body .otp-box { background-image: linear-gradient(#0B0B0D,#0B0B0D); }
      .otp-white { color: #FFFFFF !important; }
      .otp-copy { color: #B4B4BC !important; }
      .otp-note { background-color: #242428 !important; border-left-color: #E4E4E7 !important; }
    }
    [data-ogsc] .otp-bg { background-color: #121214 !important; }
    [data-ogsc] .otp-card { background-color: #1B1B1E !important; border-color: #2E2E33 !important; }
    [data-ogsc] .otp-footer { border-color: #2E2E33 !important; }
    [data-ogsc] .otp-header, [data-ogsc] .otp-box { background-color: #0B0B0D !important; }
    [data-ogsc] .otp-white { color: #FFFFFF !important; }
    [data-ogsc] .otp-copy { color: #B4B4BC !important; }
    [data-ogsc] .otp-note { background-color: #242428 !important; border-left-color: #E4E4E7 !important; }
  </style>
</head>
<body class="otp-body otp-bg" style="margin:0;padding:0;background-color:#F7F6F3;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
  <div aria-hidden="true" style="display:none!important;visibility:hidden;mso-hide:all;opacity:0;overflow:hidden;max-height:0;max-width:0;font-size:1px;line-height:1px;">${esc(preheader)}${esc(previewPadding)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="otp-bg" bgcolor="#F7F6F3" style="background-color:#F7F6F3;">
    <tr><td align="center" style="padding:24px 12px;">
      <!--[if mso]><table role="presentation" width="520" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="otp-card" bgcolor="#FFFFFF" style="max-width:520px;margin:0 auto;background-color:#FFFFFF;border:1px solid #ECE9E2;border-radius:14px;border-collapse:separate;">
        <tr><td class="otp-header" bgcolor="#0B0B0D" style="background-color:#0B0B0D;border-radius:13px 13px 0 0;padding:20px 22px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            <tr>
              <td align="left" valign="middle">
                <img src="${esc(emailBrandLogoLightUrl())}" alt="365D4U" width="36" height="33" style="display:block;border:0;outline:none;text-decoration:none;width:36px;height:33px;color:#ffffff;font-size:16px;font-weight:700;letter-spacing:0.06em;line-height:33px;">
              </td>
              <td align="right" valign="middle">
                <div class="gmail-screen"><div class="gmail-difference">
                  <span style="display:inline-block;border:1px solid #27272A;border-radius:999px;padding:4px 9px;font-family:Arial,Helvetica,sans-serif;font-size:9.5px;line-height:13px;font-weight:700;letter-spacing:0.16em;color:#A1A1AA;">PRIVATE CLIENT</span>
                </div></div>
              </td>
            </tr>
          </table>
        </td></tr>
        <tr><td align="left" style="padding:22px 22px 20px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;">
          <h1 class="otp-white" style="margin:0 0 8px;font-size:22px;line-height:28px;letter-spacing:-0.02em;font-weight:700;color:#111111;text-wrap:balance;">${esc(heading)}</h1>
          <p class="otp-copy" style="margin:0 0 18px;font-size:14px;line-height:22px;color:#525252;text-wrap:pretty;">${esc(intro)}</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            <tr><td class="otp-box" align="center" bgcolor="#111111" style="background-color:#111111;border-radius:10px;padding:18px 8px 14px;">
              <div class="gmail-screen"><div class="gmail-difference">
                <div class="otp-white" dir="ltr" style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,'Courier New',monospace;font-size:34px;line-height:42px;font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:0.24em;padding-left:0.24em;white-space:nowrap;color:#FFFFFF;-webkit-user-select:all;user-select:all;">${esc(code)}</div>
                <div style="padding-top:8px;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:16px;color:#A1A1AA;">${esc(expiry)}</div>
              </div></div>
            </td></tr>
            <tr><td style="padding:18px 0;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr><td class="otp-note otp-copy" bgcolor="#F7F6F3" style="background-color:#F7F6F3;border-left:3px solid #111111;border-radius:0 8px 8px 0;padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:18px;color:#525252;">${esc(securityNote)}</td></tr>
              </table>
            </td></tr>
            <tr><td class="otp-footer otp-copy" style="border-top:1px solid #ECE9E2;padding-top:14px;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:17px;color:#737373;">
              <strong class="otp-white" style="font-weight:700;color:#404040;">${esc(brand)}</strong> · ${esc(company)}<br>
              ${esc(help)} <a class="otp-white" href="mailto:${esc(support)}" style="text-decoration:underline;color:#111111;">${esc(support)}</a>
            </td></tr>
          </table>
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`
  return { subject, text, html }
}
