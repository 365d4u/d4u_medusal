export const FLOATING_CONTACT_OPEN_EVENT = '365d4u:floating-contact:open' as const
export const FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR =
  'data-floating-contact-external-trigger' as const
export const FLOATING_CONTACT_EXTERNAL_TRIGGER_SELECTOR =
  `[${FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR}="true"]` as const

export const FLOATING_CONTACT_DOUBLE_TAP_GUARD_MS = 350
export const FLOATING_CONTACT_DOUBLE_TAP_RADIUS_PX = 24

export interface FloatingContactOpenDetail {
  source?: string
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
