export const OCEAN_PROD_ORIGIN = 'https://secure.oceanpayment.com'
export const OCEAN_SANDBOX_ORIGIN = 'https://test-secure.oceanpayment.com'

const OCEAN_ALL_ORIGINS = new Set<string>([
  OCEAN_PROD_ORIGIN,
  OCEAN_SANDBOX_ORIGIN,
])

export interface ActiveOceanPanelSession {
  mountToken: string
  attemptRef: string
  sandbox: boolean
  method: 'Credit Card' | 'ApplePay'
  getActiveIframeWindow: () => MessageEventSource | null
}

export interface MessageTargetLike {
  addEventListener: (
    type: 'message',
    listener: (event: MessageEvent) => void,
    options?: boolean | AddEventListenerOptions
  ) => void
  removeEventListener: (
    type: 'message',
    listener: (event: MessageEvent) => void,
    options?: boolean | EventListenerOptions
  ) => void
}

export interface OceanMessageGuardController {
  activate: (session: ActiveOceanPanelSession) => void
  deactivate: (mountToken: string) => void
  isActive: (mountToken: string) => boolean
  getActiveSession: () => ActiveOceanPanelSession | null
  destroy: () => void
}

/**
 * Installs a single capture-phase `window` `message` guard BEFORE the pinned
 * Oceanpayment vendor SDK scripts register their bubble-phase listeners.
 * Any `postMessage` from an Oceanpayment origin is blocked with
 * `stopImmediatePropagation()` unless:
 * 1. An `OceanEmbeddedPanel` session is currently mounted,
 * 2. `event.origin` strictly matches the active attempt's sandbox/prod origin, and
 * 3. `event.source` strictly matches the currently mounted iframe's `contentWindow`.
 */
export function installOceanMessageGuard(
  target: MessageTargetLike
): OceanMessageGuardController {
  let activeSession: ActiveOceanPanelSession | null = null

  const onMessageCapture = (event: MessageEvent) => {
    const origin =
      typeof event.origin === 'string' ? event.origin.toLowerCase() : ''
    if (!OCEAN_ALL_ORIGINS.has(origin)) {
      return
    }

    if (!activeSession) {
      event.stopImmediatePropagation()
      return
    }

    const expectedOrigin = activeSession.sandbox
      ? OCEAN_SANDBOX_ORIGIN
      : OCEAN_PROD_ORIGIN
    if (origin !== expectedOrigin) {
      event.stopImmediatePropagation()
      return
    }

    const activeIframeWindow = activeSession.getActiveIframeWindow()
    if (!activeIframeWindow || event.source !== activeIframeWindow) {
      event.stopImmediatePropagation()
      return
    }
  }

  target.addEventListener('message', onMessageCapture, true)

  return {
    activate(session: ActiveOceanPanelSession) {
      activeSession = session
    },
    deactivate(mountToken: string) {
      if (activeSession?.mountToken === mountToken) {
        activeSession = null
      }
    },
    isActive(mountToken: string) {
      return activeSession?.mountToken === mountToken
    },
    getActiveSession() {
      return activeSession
    },
    destroy() {
      activeSession = null
      target.removeEventListener('message', onMessageCapture, true)
    },
  }
}

const windowGuards = new WeakMap<object, OceanMessageGuardController>()

export function getOceanMessageGuardForWindow(
  win: Window
): OceanMessageGuardController {
  const existing = windowGuards.get(win)
  if (existing) return existing
  const installed = installOceanMessageGuard(win as unknown as MessageTargetLike)
  windowGuards.set(win, installed)
  return installed
}
