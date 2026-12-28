import type { ResolvedContactChannelsView } from '../contact-channels.ts'
import { PROTECTED_CONTACT_CONFIG } from '../../content/pages/contact-config.ts'
import { recordCopyContactBehavior } from './behavior.ts'
import { trackContact } from './events.ts'
import { CONTACT_PLACEMENTS, trackingPageUrl } from './types.ts'

// Compare only the current selection. Never read clipboard data, log selection
// contents, change the clipboard or attach a listener to an editable surface.
export function contactCopyListener(view: ResolvedContactChannelsView) {
  const values = new Set([view.email?.address, ...[view.sms, view.whatsapp, view.phone]
    .flatMap(channel => [channel?.display, channel?.phone])])
  const protectedValues = new Set<string>([PROTECTED_CONTACT_CONFIG.email.displayValue,
    PROTECTED_CONTACT_CONFIG.call.displayValue, PROTECTED_CONTACT_CONFIG.imessageSms.displayValue,
    PROTECTED_CONTACT_CONFIG.whatsapp.displayValue])
  const editable = 'input, textarea, select, form, [contenteditable], [role="textbox"]'
  return (event: ClipboardEvent) => {
    try {
      const path = window.location.pathname
      if (event.defaultPrevented || !trackingPageUrl('https://store.invalid' + path) ||
          (event.target instanceof Element && event.target.closest(editable))) return
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return
      const node = selection.getRangeAt(0).commonAncestorContainer
      const el = node instanceof Element ? node : node.parentElement
      if (!el || el.closest(editable)) return
      const hint = el.closest('[data-contact-placement]')?.getAttribute('data-contact-placement')
      const placement = CONTACT_PLACEMENTS.find(p => p === hint) ??
        (el.closest('header,footer') ? 'header_footer' : path.startsWith('/product/') ? 'pdp_custom_cta' :
          /policy|refund_returns|intellectual-property/.test(path) ? 'policy' : 'contact_page')
      const selected = selection.toString().trim()
      if (selected && (values.has(selected) || (['policy','sms_consent','contact_page'].includes(placement) &&
          protectedValues.has(selected)))) {
        recordCopyContactBehavior({ placement, domEvent: event })
        trackContact({ channel: 'copy_contact', placement })
      }
    } catch { /* Copy must work even when the DOM or selection is unavailable. */ }
  }
}
