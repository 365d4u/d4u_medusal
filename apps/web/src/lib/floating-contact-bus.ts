export const FLOATING_CONTACT_OPEN_EVENT = '365d4u:floating-contact:open' as const
export const CONTACT_MENU_OPENED_EVENT = '365d4u:contact-menu:opened' as const
export const FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR =
  'data-floating-contact-external-trigger' as const
export const FLOATING_CONTACT_EXTERNAL_TRIGGER_SELECTOR =
  `[${FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR}="true"]` as const
export const FLOATING_CONTACT_TRIGGER_HASH = '#open-contact' as const
export const FLOATING_CONTACT_TRIGGER_HREF = '/contact#open-contact' as const

export const FLOATING_CONTACT_DOUBLE_TAP_GUARD_MS = 350
export const FLOATING_CONTACT_DOUBLE_TAP_RADIUS_PX = 24

export const ANCHORED_CONTACT_PANEL_ESTIMATED_HEIGHT_PX = 352
export const ANCHORED_CONTACT_PANEL_GAP_PX = 10
export const ANCHORED_CONTACT_PANEL_VIEWPORT_MARGIN_PX = 12
export const ANCHORED_CONTACT_PANEL_MIN_MAX_HEIGHT_PX = 180

export type ContactMenuOwner =
  | 'floating_contact_widget'
  | 'pdp_custom_quote_cta'
  | 'pdp_sticky_custom_quote_cta'
  | (string & {})

export interface ContactMenuOpenedDetail {
  owner: ContactMenuOwner
}

export type AnchoredContactPopoverPlacement = 'bottom' | 'top'

export interface AnchoredContactPopoverPlacementInput {
  anchorTop: number
  anchorBottom: number
  viewportHeight: number
  headerBottom?: number
  panelHeight?: number
  gapPx?: number
  viewportMarginPx?: number
}

export interface AnchoredContactPopoverPlacementResult {
  placement: AnchoredContactPopoverPlacement
  maxHeightPx: number
}

export interface FloatingContactOpenDetail {
  source?: string
  orderNo?: string
  clientX?: number
  clientY?: number
  returnFocusEl?: HTMLElement | null
}

export interface FloatingContactGuardState {
  openedAt: number
  x: number
  y: number
}

export interface FloatingContactClickSample {
  now: number
  detail: number
  clientX: number
  clientY: number
  pointerType?: string
}

/**
 * Dispatches a cancelable browser event instructing the single mounted
 * `FloatingContactWidget` instance to open (or remain open and focus its
 * first recommended channel when already expanded).
 *
 * Returns `true` ONLY when an active (hydrated, non-silent-route) widget
 * listener called `event.preventDefault()` to claim the interaction; returns
 * `false` in SSR, before hydration, or on silent routes so native `<Link href="/contact">`
 * triggers degrade cleanly to `/contact`.
 */
export function openFloatingContactWidget(
  detail?: FloatingContactOpenDetail
): boolean {
  if (typeof window === 'undefined') {
    return false
  }
  const event = new CustomEvent<FloatingContactOpenDetail>(
    FLOATING_CONTACT_OPEN_EVENT,
    {
      detail,
      cancelable: true,
    }
  )
  window.dispatchEvent(event)
  return event.defaultPrevented
}

/**
 * Viewport-aware semantic alias for `openFloatingContactWidget`:
 * - Desktop (`>= 768px`) and mobile routes without `MobileBottomTabBar` (e.g. `/track/*`)
 *   are handled by `FloatingContactWidget`.
 * - Mobile (`< 768px`) routes with `MobileBottomTabBar` mounted are handled by
 *   `MobileBottomTabBar` (centered native sheet/menu).
 */
export const openContactMenu = openFloatingContactWidget

const FLOATING_CONTACT_URL_BASE = 'https://365d4u.invalid'

/**
 * Returns `true` when an internal banner/slide `href` targets opening the
 * Contact Us floating widget in place instead of navigating away.
 * Supports the canonical `/contact#open-contact` (which degrades cleanly to
 * `/contact` on right-click, new tab, no-JS, or disabled floating widget)
 * as well as the `#open-contact` convenience alias.
 */
export function isOpenFloatingContactHref(
  href: string | null | undefined
): boolean {
  if (typeof href !== 'string') return false
  const trimmed = href.trim()
  if (!trimmed || trimmed.startsWith('//')) return false
  if (trimmed.toLowerCase() === FLOATING_CONTACT_TRIGGER_HASH) {
    return true
  }
  if (!trimmed.startsWith('/')) {
    return false
  }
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

/**
 * Resolves the safe navigation fallback `href` rendered on `<Link>` for a
 * floating-contact trigger slide. Canonical `/contact#open-contact` is kept
 * verbatim, while the `#open-contact` convenience alias resolves to `/contact`
 * so disabled-widget, no-JS, and new-tab fallbacks always land on `/contact`.
 */
export function resolveFloatingContactTriggerFallbackHref(href: string): string {
  if (isOpenFloatingContactHref(href) && href.trim().startsWith('#')) {
    return '/contact'
  }
  return href
}

interface ClosestCapableLike {
  closest?: (selector: string) => unknown
  parentElement?: ClosestCapableLike | null
}

/**
 * Returns `true` when an event target originates inside an external trigger
 * (e.g. PDP `Request a Custom Quote` or sticky `Request Quote` CTA) so the
 * floating widget's document-level outside-click handler does not dismiss the
 * panel on `pointerdown` before the trigger's `click` handler runs.
 */
export function isFloatingContactExternalTriggerTarget(
  target: EventTarget | null
): boolean {
  if (!target || typeof target !== 'object') {
    return false
  }
  const candidate = target as ClosestCapableLike
  const element =
    typeof candidate.closest === 'function'
      ? candidate
      : candidate.parentElement && typeof candidate.parentElement.closest === 'function'
        ? candidate.parentElement
        : null
  if (!element || typeof element.closest !== 'function') {
    return false
  }
  return Boolean(element.closest(FLOATING_CONTACT_EXTERNAL_TRIGGER_SELECTOR))
}

/**
 * Detects an accidental in-place double-click / double-tap right after an
 * external trigger opens the floating contact panel over the trigger's coordinates.
 * Never suppresses keyboard activations (`detail === 0` and empty `pointerType`),
 * clicks outside the radius, or clicks after the guard window expires.
 */
export function shouldSuppressAccidentalChannelClick(
  guard: FloatingContactGuardState | null,
  click: FloatingContactClickSample,
  windowMs = FLOATING_CONTACT_DOUBLE_TAP_GUARD_MS,
  radiusPx = FLOATING_CONTACT_DOUBLE_TAP_RADIUS_PX
): boolean {
  if (!guard) return false
  const isPointerClick =
    click.detail > 0 ||
    click.pointerType === 'mouse' ||
    click.pointerType === 'touch' ||
    click.pointerType === 'pen'
  if (!isPointerClick) return false
  const elapsed = click.now - guard.openedAt
  if (elapsed < 0 || elapsed >= windowMs) return false
  if (!Number.isFinite(click.clientX) || !Number.isFinite(click.clientY)) {
    return false
  }
  const distance = Math.hypot(click.clientX - guard.x, click.clientY - guard.y)
  return distance <= radiusPx
}

/**
 * Broadcasts that a specific contact channel menu instance has opened so all
 * other contact menus on the page (e.g. bottom-right FloatingContactWidget vs.
 * PDP in-place Request a Custom Quote anchored menus) close immediately,
 * ensuring at most one contact channel menu is expanded at any time.
 */
export function notifyContactMenuOpened(owner: ContactMenuOwner): void {
  if (typeof window === 'undefined') {
    return
  }
  window.dispatchEvent(
    new CustomEvent<ContactMenuOpenedDetail>(CONTACT_MENU_OPENED_EVENT, {
      detail: { owner },
    })
  )
}

/**
 * Subscribes to mutual-exclusion open notifications from other contact menus.
 * Ignores events dispatched by `selfOwner`.
 */
export function subscribeContactMenuOpened(
  selfOwner: ContactMenuOwner,
  onOtherMenuOpened: (owner: ContactMenuOwner) => void
): () => void {
  if (typeof window === 'undefined') {
    return () => {}
  }
  const listener = (event: Event) => {
    const detail =
      event instanceof CustomEvent
        ? (event.detail as ContactMenuOpenedDetail | undefined)
        : undefined
    const owner = detail?.owner
    if (!owner || owner === selfOwner) {
      return
    }
    onOtherMenuOpened(owner)
  }
  window.addEventListener(CONTACT_MENU_OPENED_EVENT, listener)
  return () => {
    window.removeEventListener(CONTACT_MENU_OPENED_EVENT, listener)
  }
}

/**
 * Computes whether an in-place anchored contact channel menu opens below its
 * trigger button (`bottom`) or flips above it (`top`) when viewport space
 * below is insufficient, along with a safe `maxHeightPx` that keeps the panel
 * fully inside the visible viewport below the sticky header.
 */
export function resolveAnchoredContactPopoverPlacement({
  anchorTop,
  anchorBottom,
  viewportHeight,
  headerBottom = 0,
  panelHeight = ANCHORED_CONTACT_PANEL_ESTIMATED_HEIGHT_PX,
  gapPx = ANCHORED_CONTACT_PANEL_GAP_PX,
  viewportMarginPx = ANCHORED_CONTACT_PANEL_VIEWPORT_MARGIN_PX,
}: AnchoredContactPopoverPlacementInput): AnchoredContactPopoverPlacementResult {
  const safeViewportHeight =
    Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 800
  const safeHeaderBottom =
    Number.isFinite(headerBottom) && headerBottom > 0 ? headerBottom : 0
  const safePanelHeight =
    Number.isFinite(panelHeight) && panelHeight > 0
      ? panelHeight
      : ANCHORED_CONTACT_PANEL_ESTIMATED_HEIGHT_PX

  const availableBelow = Math.max(
    0,
    safeViewportHeight - anchorBottom - gapPx - viewportMarginPx
  )
  const availableAbove = Math.max(
    0,
    anchorTop - safeHeaderBottom - gapPx - viewportMarginPx
  )

  if (availableBelow >= safePanelHeight) {
    return {
      placement: 'bottom',
      maxHeightPx: Math.max(
        ANCHORED_CONTACT_PANEL_MIN_MAX_HEIGHT_PX,
        Math.floor(availableBelow)
      ),
    }
  }

  if (availableAbove > availableBelow) {
    return {
      placement: 'top',
      maxHeightPx: Math.max(
        ANCHORED_CONTACT_PANEL_MIN_MAX_HEIGHT_PX,
        Math.floor(availableAbove)
      ),
    }
  }

  return {
    placement: 'bottom',
    maxHeightPx: Math.max(
      ANCHORED_CONTACT_PANEL_MIN_MAX_HEIGHT_PX,
      Math.floor(availableBelow)
    ),
  }
}
