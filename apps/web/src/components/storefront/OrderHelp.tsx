'use client'

import Link from 'next/link'
import { Package, X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type MouseEvent } from 'react'
import {
  notifyContactMenuOpened,
  openFloatingContactWidget,
  subscribeContactMenuOpened,
} from '@/lib/floating-contact-bus'
import { registerGuardedLinkClick, trackChatHistoryAuthClick } from '@/lib/tracking'
import styles from './OrderHelp.module.css'

export const ORDER_HELP_DISMISSED_KEY = '365d4u.order-help.dismissed.v1'
let dismissedInDocument = false

// No account lookup or customer information is needed for this reminder.
function rememberDismissal() {
  dismissedInDocument = true
  try {
    window.localStorage.setItem(ORDER_HELP_DISMISSED_KEY, '1')
  } catch {
    // In private browsing we can still remember client-side dismissal.
  }
}

function isDismissed() {
  if (dismissedInDocument) return true
  try {
    return window.localStorage.getItem(ORDER_HELP_DISMISSED_KEY) === '1'
  } catch {
    return false
  }
}

export function OrderHelp({
  onExpandedChange,
}: {
  onExpandedChange?: (expanded: boolean) => void
} = {}) {
  const [expanded, setExpanded] = useState(false)
  const root = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const titleId = useId()

  useEffect(() => {
    if (isDismissed()) return
    // Default expanded on both desktop and mobile until explicitly dismissed via close (×).
    // Don't steal keyboard focus when the reminder appears automatically.
    setExpanded(true)
  }, [])

  useEffect(() => {
    onExpandedChange?.(expanded)
  }, [expanded, onExpandedChange])

  useEffect(() => {
    return () => {
      onExpandedChange?.(false)
    }
  }, [onExpandedChange])

  function dismiss() {
    rememberDismissal()
    setExpanded(false)
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }))
  }

  useEffect(() => {
    if (!expanded) return
    let deferredTimer: number | null = null
    let deferredCleanup: (() => void) | null = null

    function clearDeferred() {
      if (deferredTimer !== null) {
        window.clearTimeout(deferredTimer)
        deferredTimer = null
      }
      deferredCleanup?.()
      deferredCleanup = null
    }

    function onOutside(event: Event) {
      const target = event.target
      if (!(target instanceof Node) || root.current?.contains(target)) return
      // Let taps on the bottom-left StatementVideo/Livestream bar complete their click before collapsing.
      const targetEl = target instanceof Element ? target : target.parentElement
      if (
        event.type === 'pointerdown' &&
        targetEl?.closest('[data-statement-video="true"]')
      ) {
        clearDeferred()
        const onPointerFinish = () => {
          clearDeferred()
          deferredTimer = window.setTimeout(() => {
            deferredTimer = null
            setExpanded(false)
          }, 0)
        }
        window.addEventListener('pointerup', onPointerFinish, { once: true })
        window.addEventListener('pointercancel', onPointerFinish, { once: true })
        deferredCleanup = () => {
          window.removeEventListener('pointerup', onPointerFinish)
          window.removeEventListener('pointercancel', onPointerFinish)
        }
        return
      }
      setExpanded(false)
    }
    function onKey(event: KeyboardEvent) {
      if (!event.defaultPrevented && event.key === 'Escape') dismiss()
    }

    const unsubscribe = subscribeContactMenuOpened('order_help', () => setExpanded(false))
    document.addEventListener('pointerdown', onOutside)
    document.addEventListener('focusin', onOutside)
    document.addEventListener('keydown', onKey)
    return () => {
      clearDeferred()
      unsubscribe()
      document.removeEventListener('pointerdown', onOutside)
      document.removeEventListener('focusin', onOutside)
      document.removeEventListener('keydown', onKey)
    }
  }, [expanded])

  function showContacts(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    // Keep the native contact page link if the concierge is disabled.
    if (openFloatingContactWidget({
      source: 'order_help',
      clientX: event.clientX,
      clientY: event.clientY,
      returnFocusEl: trigger.current,
    })) {
      event.preventDefault()
      setExpanded(false)
    }
  }

  function trackChatHistoryLink() {
    try {
      trackChatHistoryAuthClick({
        placement: 'order_help_modal', action: 'chat_history_link', method: 'chat_history_page',
      })
    } catch {
      // Keep the link usable if analytics fails.
    }
  }

  return (
    <aside
      ref={root}
      aria-label="Order help"
      data-testid="order-help"
      data-expanded={expanded ? 'true' : 'false'}
      className={expanded ? styles.expanded : styles.compact}
    >
      <button
        ref={trigger}
        type="button"
        hidden={expanded}
        aria-expanded={expanded}
        aria-controls={expanded ? panelId : undefined}
        className={styles.trigger}
        onClick={() => {
          notifyContactMenuOpened('order_help')
          setExpanded(true)
          requestAnimationFrame(() => close.current?.focus({ preventScroll: true }))
        }}
      >
        <Package aria-hidden="true" size={19} strokeWidth={1.8} />
        Find my order
      </button>
      {expanded && (
        <section id={panelId} aria-labelledby={titleId} className={styles.panel}>
          <button
            type="button"
            ref={close}
            aria-label="Minimize order help"
            className={styles.close}
            onClick={dismiss}
          >
            <X aria-hidden="true" size={19} />
          </button>
          <h2 id={titleId}>Looking for your order?</h2>
          <p>
            Sign in with <strong>the email on your order</strong> to see order details and any linked chats.
          </p>
          <div className={styles.actions}>
            <Link href="/account/orders" prefetch={false}>View orders</Link>
            <Link
              ref={anchor => registerGuardedLinkClick(anchor, trackChatHistoryLink)}
              href="/account/chat-history"
              prefetch={false}
              onClick={trackChatHistoryLink}
            >Chat history</Link>
          </div>
          <div className={styles.support}>
            Can’t find your order?{' '}
            <Link href="/contact" prefetch={false} onClick={showContacts}>Message Us</Link>
          </div>
        </section>
      )}
    </aside>
  )
}
