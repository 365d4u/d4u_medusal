import { mailEscape as esc } from './mail-escape'

const DEFAULT_EMAIL_BRAND_LOGO_LIGHT_URL = 'https://img.3654u.top/c365/brand/logo-365d4u-light.png'

export function secureEmailUrl(value?: string) {
  // Require an explicit HTTPS authority without userinfo before URL parsing can normalize it.
  if (!value || !/^https:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value) || /[\s\x00-\x1f\x7f\\<>"'{}]/.test(value)) return null
  return URL.parse(value)
}

function emailBrandLogoLightUrl() {
  const url = secureEmailUrl(process.env.EMAIL_BRAND_LOGO_LIGHT_URL)
  // The image is also embedded in the editable invoice template. Avoid forbidden attribute-like query keys.
  return url && !/\bon\w+\s*=|javascript\s*:/i.test(url.href) ? url.href : DEFAULT_EMAIL_BRAND_LOGO_LIGHT_URL
}

const brand = '365D4U | Custom365D'
const company = 'Masterpiece Innovation Design Co., Limited.'
const help = '365d4u.com & custom365d.com are the same brand · Need help?'
const support = 'support@custom365d.com'
const previewPadding = '\u200C\u00A0'.repeat(90)

export const brandFooterText = `${brand} · ${company}\n${help} ${support}`

interface BrandEmail {
  heading: string
  preheader: string
  badge: 'PRIVATE CLIENT' | 'ORDER RECEIPT' | 'CUSTOM STUDIO'
  width?: 520 | 560
  // Only markup composed by our templates. Escape all dynamic fields before inserting them.
  bodyHtml: string
}

export function brandEmailLayout({ heading, preheader, badge, width = 560, bodyHtml }: BrandEmail) {
  const cardClass = width === 520 ? 'otp-card' : 'mail-card'
  return `<!doctype html>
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
    u + .body .mail-header { background-image: linear-gradient(#0B0B0D,#0B0B0D); }
    u + .body .mail-box { background-image: linear-gradient(#111111,#111111); }
    u + .body .gmail-screen { background: #000000; mix-blend-mode: screen; }
    u + .body .gmail-difference { background: #000000; mix-blend-mode: difference; }
    @media (prefers-color-scheme: dark) {
      .mail-bg { background-color: #121214 !important; }
      .${cardClass} { background-color: #1B1B1E !important; border-color: #2E2E33 !important; }
      .mail-footer, .mail-detail { border-color: #2E2E33 !important; }
      .mail-status { background-color: #103C30 !important; color: #98E6C2 !important; }
      .mail-button { background-color: #FFFFFF !important; color: #0B0B0D !important; }
      .mail-header, .mail-box { background-color: #0B0B0D !important; }
      u + .body .mail-box { background-image: linear-gradient(#0B0B0D,#0B0B0D); }
      .mail-white { color: #FFFFFF !important; }
      .mail-copy { color: #B4B4BC !important; }
      .mail-note { background-color: #242428 !important; border-left-color: #E4E4E7 !important; }
    }
    [data-ogsc] .mail-bg { background-color: #121214 !important; }
    [data-ogsc] .${cardClass} { background-color: #1B1B1E !important; border-color: #2E2E33 !important; }
    [data-ogsc] .mail-footer, [data-ogsc] .mail-detail { border-color: #2E2E33 !important; }
    [data-ogsc] .mail-status { background-color: #103C30 !important; color: #98E6C2 !important; }
    [data-ogsc] .mail-button { background-color: #FFFFFF !important; color: #0B0B0D !important; }
    [data-ogsc] .mail-header, [data-ogsc] .mail-box { background-color: #0B0B0D !important; }
    [data-ogsc] .mail-white { color: #FFFFFF !important; }
    [data-ogsc] .mail-copy { color: #B4B4BC !important; }
    [data-ogsc] .mail-note { background-color: #242428 !important; border-left-color: #E4E4E7 !important; }
  </style>
</head>
<body class="body mail-bg" style="margin:0;padding:0;background-color:#F7F6F3;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
  <div aria-hidden="true" style="display:none!important;visibility:hidden;mso-hide:all;opacity:0;overflow:hidden;max-height:0;max-width:0;font-size:1px;line-height:1px;">${esc(preheader)}${esc(previewPadding)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="mail-bg" bgcolor="#F7F6F3" style="background-color:#F7F6F3;">
    <tr><td align="center" style="padding:24px 12px;">
      <!--[if mso]><table role="presentation" width="${width}" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="${cardClass}" bgcolor="#FFFFFF" style="max-width:${width}px;margin:0 auto;background-color:#FFFFFF;border:1px solid #ECE9E2;border-radius:14px;border-collapse:separate;">
        <tr><td class="mail-header" bgcolor="#0B0B0D" style="background-color:#0B0B0D;border-radius:13px 13px 0 0;padding:20px 22px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            <tr>
              <td align="left" valign="middle">
                <img src="${esc(emailBrandLogoLightUrl())}" alt="365D4U" width="36" height="33" style="display:block;border:0;outline:none;text-decoration:none;width:36px;height:33px;color:#ffffff;font-size:16px;font-weight:700;letter-spacing:0.06em;line-height:33px;">
              </td>
              <td align="right" valign="middle">
                <div class="gmail-screen"><div class="gmail-difference">
                  <span style="display:inline-block;border:1px solid #27272A;border-radius:999px;padding:4px 9px;font-family:Arial,Helvetica,sans-serif;font-size:9.5px;line-height:13px;font-weight:700;letter-spacing:0.16em;color:#A1A1AA;">${esc(badge)}</span>
                </div></div>
              </td>
            </tr>
          </table>
        </td></tr>
        <tr><td align="left" style="padding:22px 22px 20px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;overflow-wrap:anywhere;word-break:break-word;">
          ${bodyHtml}
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            <tr><td class="mail-footer mail-copy" style="border-top:1px solid #ECE9E2;padding-top:14px;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:17px;color:#737373;">
              <strong class="mail-white" style="font-weight:700;color:#404040;">${esc(brand)}</strong> · ${esc(company)}<br>
              ${esc(help)} <a class="mail-white" href="mailto:${esc(support)}" style="text-decoration:underline;color:#111111;">${esc(support)}</a>
            </td></tr>
          </table>
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`
}

export function emailIntro(heading: string, intro: string) {
  return `<h1 class="mail-white" style="margin:0 0 8px;font-size:22px;line-height:28px;letter-spacing:-0.02em;font-weight:700;color:#111111;text-wrap:balance;">${esc(heading)}</h1>
    ${intro ? `<p class="mail-copy" style="margin:0 0 18px;font-size:14px;line-height:22px;color:#525252;text-wrap:pretty;">${esc(intro).replace(/\n/g, '<br>')}</p>` : ''}`
}

export function emailNote(note: string) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
    <tr><td class="mail-note mail-copy" bgcolor="#F7F6F3" style="background-color:#F7F6F3;border-left:3px solid #111111;border-radius:0 8px 8px 0;padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:18px;color:#525252;font-variant-numeric:tabular-nums;">${esc(note)}</td></tr>
    <tr><td height="18" style="height:18px;line-height:0;font-size:0;">&nbsp;</td></tr>
  </table>`
}

export function darkEmailCard(contentHtml: string) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
    <tr><td class="mail-box" align="center" bgcolor="#111111" style="background-color:#111111;border-radius:10px;padding:18px 8px 14px;">
      <div class="gmail-screen"><div class="gmail-difference">${contentHtml}</div></div>
    </td></tr>
    <tr><td height="18" style="height:18px;line-height:0;font-size:0;">&nbsp;</td></tr>
  </table>`
}

export const paymentConfirmed = '✓ Payment Confirmed'

export function paymentBadge(order?: string) {
  const className = order ? 'mail-note mail-copy' : 'mail-status'
  const colors = order ? 'background-color:#F7F6F3;color:#525252;' : 'background-color:#E7F6EF;color:#116344;'
  return `<div style="padding-bottom:12px;"><span class="${className}" style="${colors}display:inline-block;border-radius:999px;padding:5px 10px;font-size:12px;line-height:16px;font-weight:600;">${esc(order || paymentConfirmed)}</span></div>`
}

export function emailMoney(major: string, currency: string) {
  return `${currency === 'USD' ? '$' : ''}${major} ${currency}`
}

export function amountCard(label: string, amount: string) {
  return darkEmailCard(`<div style="font:12px/18px Arial,Helvetica,sans-serif;color:#B4B4BC;">${esc(label)}</div>
    <div class="mail-white" dir="ltr" style="padding-top:4px;font:700 28px/36px Arial,Helvetica,sans-serif;font-variant-numeric:tabular-nums;letter-spacing:-0.02em;color:#FFFFFF;">${esc(amount)}</div>`)
}

export function emailLink(label: string, url: string) {
  return `<a class="mail-white" href="${esc(url)}" rel="nofollow noopener noreferrer" style="font:600 13px/20px Arial,Helvetica,sans-serif;color:#111111;text-decoration:underline;">${esc(label)}</a>`
}

interface DetailCard {
  title: string
  details: string
  amount?: string
  progressUrl?: string
}

export function detailCard({ title, details, amount, progressUrl }: DetailCard) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed;">
    <tr><td class="mail-detail" style="border:1px solid #ECE9E2;border-radius:10px;padding:14px 16px;font-family:Arial,Helvetica,sans-serif;overflow-wrap:anywhere;word-break:break-word;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
        <tr>
          <td class="mail-white" valign="top" style="font-size:14px;line-height:21px;font-weight:700;color:#111111;">${esc(title)}</td>
          ${amount ? `<td class="mail-white" align="right" valign="top" style="padding-left:8px;font-size:14px;line-height:21px;font-weight:700;font-variant-numeric:tabular-nums;color:#111111;white-space:nowrap;">${esc(amount)}</td>` : ''}
        </tr>
      </table>
      <div class="mail-copy" style="font-size:13px;line-height:21px;color:#525252;font-variant-numeric:tabular-nums;white-space:pre-line;">${esc(details).replace(/\n/g, '<br>')}</div>
      ${progressUrl ? `<div style="padding-top:8px;">${emailLink('View Order Progress', progressUrl)}</div>` : ''}
    </td></tr>
    <tr><td height="12" style="height:12px;line-height:0;font-size:0;">&nbsp;</td></tr>
  </table>`
}

export function emailButton(label: string, url: string, secondaryHtml = '') {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
    <tr><td align="center" style="padding:6px 0 18px;">
      <!--[if mso]>
      <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${esc(url)}" style="height:46px;v-text-anchor:middle;width:250px;" arcsize="50%" stroke="f" fillcolor="#0B0B0D">
        <w:anchorlock/><center style="font:700 14px Arial,sans-serif;color:#FFFFFF;">${esc(label)}</center>
      </v:roundrect>
      <![endif]-->
      <!--[if !mso]><!-->
      <a class="mail-button" href="${esc(url)}" rel="nofollow noopener noreferrer" style="display:inline-block;background-color:#0B0B0D;color:#FFFFFF;border-radius:999px;padding:14px 22px;font:700 14px/18px Arial,Helvetica,sans-serif;text-align:center;text-decoration:none;mso-hide:all;">${esc(label)}</a>
      <!--<![endif]-->
      ${secondaryHtml ? `<div style="padding-top:12px;">${secondaryHtml}</div>` : ''}
    </td></tr>
  </table>`
}
