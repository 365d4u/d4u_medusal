import { isStageShortUrl } from '../stage-short-link'
import { isChatOrderMedia } from '../../shared/contracts/live-chat-outbound'
import { brandFooterText, emailButton, emailIntro } from '../brand-email-layout'
import { mailEscape } from '../mail-escape'
import { checkedOrigin } from '../short-links'

export type StageSection = {
  order_no: string
  stage_bucket: string
  version_no: number
  message_text: string
  media_snapshot_json: { url: string; kind: string }[]
}

function formatOrderRef(orderNo: string) {
  return orderNo.startsWith('#') ? orderNo : '#' + orderNo
}

const stageLabels = new Map([
  ['sketch', 'Sketch'],
  ['cad', '3D Design'],
  ['wax', 'Wax Mold'],
  ['casting', 'Silver Mold'],
  ['finished', 'Finished Piece'],
])

function renderImages(images: { url: string; kind: string }[], safeUrl: string) {
  if (!images.length) return ''
  const single = images.length === 1
  const size = single ? 200 : 108
  const radius = single ? 10 : 8
  const cells = images
    .map((m, idx) => {
      const pad = idx < images.length - 1 ? '0 10px 0 0' : '0'
      return `<td valign="top" style="padding:${pad};"><a href="${safeUrl}" rel="nofollow noopener noreferrer" style="display:block;text-decoration:none;border:0;"><img class="mail-detail" width="${size}" height="${size}" alt="Order preview" src="${mailEscape(m.url)}" style="display:block;width:${size}px;height:${size}px;object-fit:cover;object-position:center;border-radius:${radius}px;border:1px solid #E7E3DC;box-sizing:border-box;"></a></td>`
    })
    .join('')
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:14px;border-collapse:collapse;"><tr>${cells}</tr></table>`
}

export function stageEmail(items: StageSection[], url: string, linkMode?: 'live_chat_notice' | 'track') {
  const origin = checkedOrigin(process.env.STOREFRONT_PUBLIC_ORIGIN || 'https://www.365d4u.com')
  const storefront = url.startsWith(origin + '/') &&
    /^\/(account\/messages\/notice\/|track\/pt_)[\w-]{43}$/.test(url.slice(origin.length))
  if (!storefront && !isStageShortUrl(url)) throw Error('Invalid notice URL')

  const isSingle = items.length === 1
  const isTrack = linkMode ? linkMode === 'track' : url.includes('/track/')
  const subject = isSingle
    ? 'Your order update ' + formatOrderRef(items[0].order_no)
    : 'Updates for your ' + items.length + ' orders'
  const heading = isSingle ? 'Order progress update' : 'Order progress updates'
  const intro = isSingle
    ? 'Your custom piece has a new progress update ready for your review.'
    : `You have ${items.length} order progress updates ready for your review.`
  const action = isTrack ? 'View Order Progress' : 'Open Live Chat & Reply'
  const videoLabel = isTrack ? 'Video ready to watch on your order page' : 'Video ready to watch in chat'
  const caption = isTrack
    ? 'View full-resolution photos and follow your custom order progress anytime.'
    : 'View full-resolution photos and reply directly — no sign-in required for 72 hours.'

  const safeUrl = mailEscape(url)
  const textSections: string[] = []
  const cardsHtml = items
    .map((i) => {
      const orderRef = formatOrderRef(i.order_no)
      const stageLabel = stageLabels.get(i.stage_bucket) ?? 'Update'
      const images = i.media_snapshot_json
        .filter((m) => m.kind === 'image' && isChatOrderMedia(m.url, 'image'))
        .slice(0, 4)
      const hasVideo = i.media_snapshot_json.some((m) => m.kind === 'video' && isChatOrderMedia(m.url, 'video'))
      const messageHtml = i.message_text.trim()
        ? `<p class="mail-copy" style="margin:14px 0 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:14px;line-height:1.65;color:#404040;">${mailEscape(i.message_text).replace(/\r?\n/g, '<br>')}</p>`
        : ''
      const imagesHtml = renderImages(images, safeUrl)
      const videoHtml = hasVideo
        ? `<div style="padding-top:12px;"><span class="mail-note mail-copy" style="display:inline-block;background-color:#F7F6F3;color:#404040;border-radius:999px;padding:5px 12px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:16px;font-weight:600;letter-spacing:0.01em;">&#9654;&nbsp;${mailEscape(videoLabel)}</span></div>`
        : ''

      textSections.push([`${orderRef} · ${stageLabel}`, i.message_text, hasVideo ? videoLabel : ''].filter(Boolean).join('\n'))

      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed;border-collapse:separate;">
  <tr><td class="mail-detail" style="border:1px solid #E7E3DC;border-radius:12px;padding:20px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;overflow-wrap:anywhere;word-break:break-word;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
      <tr><td class="mail-detail" style="border-bottom:1px solid #ECE9E2;padding-bottom:12px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          <tr>
            <td class="mail-white" align="left" valign="middle" style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:16px;line-height:22px;font-weight:700;letter-spacing:-0.01em;color:#0B0B0D;font-variant-numeric:tabular-nums;">${mailEscape(orderRef)}</td>
            <td align="right" valign="middle" style="padding-left:12px;white-space:nowrap;"><span class="mail-note mail-white" style="display:inline-block;background-color:#F7F6F3;color:#111111;border-radius:999px;padding:4px 10px;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:15px;font-weight:700;letter-spacing:0.05em;white-space:nowrap;">${mailEscape(stageLabel)}</span></td>
          </tr>
        </table>
      </td></tr>
    </table>
    ${messageHtml}${imagesHtml}${videoHtml}
  </td></tr>
  <tr><td height="14" style="height:14px;line-height:0;font-size:0;">&nbsp;</td></tr>
</table>`
    })
    .join('\n')

  const secondaryHtml = `<span class="mail-copy" style="font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:18px;color:#737373;">${mailEscape(caption)}</span>`
  const html = [emailIntro(heading, intro), cardsHtml, emailButton(action, url, secondaryHtml)].join('\n')
  const text = [heading, intro, '', textSections.join('\n\n'), '', action, url, caption, '', brandFooterText].join('\n')

  return { subject, text, html }
}
