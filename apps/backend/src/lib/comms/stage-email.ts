import { isChatOrderMedia } from '../../shared/contracts/live-chat-outbound'
import { mailEscape } from '../mail-escape'
import { checkedOrigin } from '../short-links'

export type StageSection = {
  order_no: string
  stage_bucket: string
  version_no: number
  message_text: string
  media_snapshot_json: { url: string; kind: string }[]
}
export function stageEmail(items: StageSection[], url: string) {
  const origin = checkedOrigin(process.env.STOREFRONT_PUBLIC_ORIGIN || 'https://www.365d4u.com')
  if (
    !url.startsWith(origin + '/') ||
    !/^\/(account\/messages\/notice\/|track\/pt_)[\w-]{43}$/.test(url.slice(origin.length))
  )
    throw Error('Invalid notice URL')
  const subject =
    items.length === 1 ? 'Your order update #' + items[0].order_no : 'Updates for your ' + items.length + ' orders'
  const action = url.includes('/track/') ? 'View order progress' : 'Open Live Chat'
  const text: string[] = []
  const body = items
    .map((i) => {
      const title =
        '#' +
        i.order_no +
        ' · ' +
        (i.stage_bucket === 'cad' ? 'CAD' : i.stage_bucket[0].toUpperCase() + i.stage_bucket.slice(1)) +
        ' V' +
        i.version_no
      const images = i.media_snapshot_json
        .filter((m) => m.kind === 'image' && isChatOrderMedia(m.url, 'image'))
        .slice(0, 4)
      const video = i.media_snapshot_json.some((m) => m.kind === 'video' && isChatOrderMedia(m.url, 'video'))
        ? 'Video available'
        : ''
      text.push([title, i.message_text, video].filter(Boolean).join('\n'))
      return (
        '<h3>' +
        mailEscape(title) +
        '</h3><p>' +
        mailEscape(i.message_text).replace(/\n/g, '<br>') +
        '</p>' +
        images.map((m) => '<img width="104" alt="Order preview" src="' + mailEscape(m.url) + '">').join('') +
        (video ? '<p>' + video + '</p>' : '') +
        '<hr>'
      )
    })
    .join('')
  return {
    subject,
    text: [...text, action + ': ' + url].join('\n\n'),
    html:
      body +
      '<p><a style="display:inline-block;background:#111;color:#fff;padding:14px 24px" href="' +
      mailEscape(url) +
      '">' +
      action +
      '</a></p>',
  }
}
