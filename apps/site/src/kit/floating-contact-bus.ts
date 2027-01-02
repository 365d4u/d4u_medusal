export const FLOATING_CONTACT_OPEN_EVENT = '365d4u:floating-contact:open' as const
export const CONTACT_MENU_OPENED_EVENT = '365d4u:contact-menu:opened' as const
export const FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR =
  'data-floating-contact-external-trigger' as const
export const FLOATING_CONTACT_EXTERNAL_TRIGGER_SELECTOR =
  `[${FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR}="true"]` as const
export const FLOATING_CONTACT_TRIGGER_HASH = '#open-contact' as const
export const FLOATING_CONTACT_TRIGGER_HREF = '/contact#open-contact' as const

export type ContactMenuOwner =
  | 'floating_contact_widget'
  | 'mobile_bottom_tabbar'
  | 'hot_story_contact'
  | (string & {})

export interface FloatingContactProductContext {
  title: string
  handle: string
  url: string
  sku?: string | null
  priceLabel?: string | null
}

export interface FloatingContactOpenDetail {
  source?: string
  orderNo?: string
  clientX?: number
  clientY?: number
  returnFocusEl?: HTMLElement | null
  productContext?: FloatingContactProductContext | null
}

export interface ContactMenuOpenedDetail {
  owner: ContactMenuOwner
}

export function openFloatingContactWidget(
  detail?: FloatingContactOpenDetail,
): boolean {
  if (typeof window === 'undefined') return false
  const event = new CustomEvent<FloatingContactOpenDetail>(
    FLOATING_CONTACT_OPEN_EVENT,
    {
      detail,
      cancelable: true,
    },
  )
  window.dispatchEvent(event)
  return event.defaultPrevented
}

export const openContactMenu = openFloatingContactWidget

const FLOATING_CONTACT_URL_BASE = 'https://365d4u.invalid'

export function isOpenFloatingContactHref(
  href: string | null | undefined,
): boolean {
  if (typeof href !== 'string') return false
  const trimmed = href.trim()
  if (!trimmed || trimmed.startsWith('//')) return false
  if (trimmed.toLowerCase() === FLOATING_CONTACT_TRIGGER_HASH) {
    return true
  }
  if (!trimmed.startsWith('/')) return false
  try {
    const parsed = new URL(trimmed, FLOATING_CONTACT_URL_BASE)
    if (parsed.origin !== FLOATING_CONTACT_URL_BASE) return false
    const normalizedPath = parsed.pathname.replace(/\/+$/, '') || '/'
    return (
      normalizedPath.toLowerCase() === '/contact' &&
      parsed.hash.toLowerCase() === FLOATING_CONTACT_TRIGGER_HASH
    )
  } catch {
    return false
  }
}

export function resolveFloatingContactTriggerFallbackHref(href: string): string {
  if (isOpenFloatingContactHref(href) && href.trim().startsWith('#')) {
    return '/contact'
  }
  return href
}

export function notifyContactMenuOpened(owner: ContactMenuOwner): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent<ContactMenuOpenedDetail>(CONTACT_MENU_OPENED_EVENT, {
      detail: { owner },
    }),
  )
}

export function subscribeContactMenuOpened(
  selfOwner: ContactMenuOwner,
  onOtherMenuOpened: (owner: ContactMenuOwner) => void,
): () => void {
  if (typeof window === 'undefined') return () => {}
  const listener = (event: Event) => {
    const detail =
      event instanceof CustomEvent
        ? (event.detail as ContactMenuOpenedDetail | undefined)
        : undefined
    const owner = detail?.owner
    if (!owner || owner === selfOwner) return
    onOtherMenuOpened(owner)
  }
  window.addEventListener(CONTACT_MENU_OPENED_EVENT, listener)
  return () => {
    window.removeEventListener(CONTACT_MENU_OPENED_EVENT, listener)
  }
}
