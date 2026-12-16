export const FLOATING_CONTACT_OPEN_EVENT = '365d4u:floating-contact:open' as const
export const FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR =
  'data-floating-contact-external-trigger' as const
export const FLOATING_CONTACT_EXTERNAL_TRIGGER_SELECTOR =
  `[${FLOATING_CONTACT_EXTERNAL_TRIGGER_ATTR}="true"]` as const

export interface FloatingContactOpenDetail {
  source?: string
}

/**
 * Dispatches a lightweight browser event instructing the single mounted
 * `FloatingContactWidget` instance to open (or remain open and focus its
 * first recommended channel when already expanded).
 */
export function openFloatingContactWidget(
  detail?: FloatingContactOpenDetail
): boolean {
  if (typeof window === 'undefined') {
    return false
  }
  window.dispatchEvent(
    new CustomEvent<FloatingContactOpenDetail>(FLOATING_CONTACT_OPEN_EVENT, {
      detail,
    })
  )
  return true
}

interface ClosestCapableLike {
  closest?: (selector: string) => unknown
  parentElement?: ClosestCapableLike | null
}

/**
 * Returns `true` when an event target originates inside an external trigger
 * (e.g. PDP `Request a Custom Quote` or sticky `Request Quote` CTA) so the
 * floating widget's document-level outside-click handler does not dismiss the
 * panel on `pointerdown` before the button's `click` handler runs.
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
