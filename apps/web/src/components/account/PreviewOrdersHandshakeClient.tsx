'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { canPreviewUnifiedOrders, type StorefrontPreviewSession } from '@d4u/contracts/customer-tools'
import { setPreviewSessionMetadata } from '@/lib/preview-orders-client'
import {
  PREVIEW_HANDSHAKE_MESSAGE_TYPES,
  PREVIEW_ORDERS_ROOT,
  PREVIEW_TOKEN_PATTERN,
} from '@/lib/preview-orders-path'

export interface PreviewOrdersHandshakeClientProps {
  allowedParentOrigins: string[]
}

type HandshakeState = 'waiting' | 'exchanging' | 'standalone' | 'expired'

function generateHandshakeNonce(): string {
  const bytes = new Uint8Array(24)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function PreviewOrdersHandshakeClient({
  allowedParentOrigins,
}: PreviewOrdersHandshakeClientProps) {
  const router = useRouter()
  const [status, setStatus] = useState<HandshakeState>('waiting')
  const consumedRef = useRef(false)
  const allowedOriginsKey = allowedParentOrigins.join('|')

  useEffect(() => {
    if (typeof window === 'undefined') return
    const allowedSet = new Set(allowedParentOrigins)
    const isPopup = Boolean(window.opener && window.opener !== window)
    const isEmbedded = window.parent !== window
    const targetParent: Window | null = isPopup
      ? window.opener
      : isEmbedded
        ? window.parent
        : null

    if (!targetParent || allowedSet.size === 0) {
      setStatus('standalone')
      return
    }

    const nonce = generateHandshakeNonce()
    let unmounted = false
    let readyTimer: number | null = null
    let timeoutTimer: number | null = null

    const stopPolling = () => {
      if (readyTimer !== null) {
        window.clearInterval(readyTimer)
        readyTimer = null
      }
      if (timeoutTimer !== null) {
        window.clearTimeout(timeoutTimer)
        timeoutTimer = null
      }
    }

    const notifyParentExpired = (reason: 'expired' | 'forbidden' | 'error') => {
      if (!isEmbedded || isPopup) return
      for (const origin of allowedSet) {
        try {
          window.parent.postMessage(
            {
              type: PREVIEW_HANDSHAKE_MESSAGE_TYPES.EXPIRED,
              reason,
            },
            origin
          )
        } catch {
          // Ignore origin mismatch on other allowed entries.
        }
      }
    }

    const sendReady = () => {
      if (consumedRef.current || unmounted) return
      for (const origin of allowedSet) {
        try {
          targetParent.postMessage(
            {
              type: PREVIEW_HANDSHAKE_MESSAGE_TYPES.READY,
              nonce,
            },
            origin
          )
        } catch {
          // Ignore mismatched allowed origins.
        }
      }
    }

    const handleMessage = (event: MessageEvent) => {
      if (consumedRef.current || unmounted) return
      if (!allowedSet.has(event.origin)) return
      if (event.source !== targetParent) return
      const data = event.data as Record<string, unknown> | null | undefined
      if (!data || typeof data !== 'object') return
      if (data.type !== PREVIEW_HANDSHAKE_MESSAGE_TYPES.CODE) return
      if (data.nonce !== nonce) return
      if (typeof data.code !== 'string' || !PREVIEW_TOKEN_PATTERN.test(data.code)) {
        return
      }

      consumedRef.current = true
      stopPolling()
      const code = data.code
      const verifiedParentOrigin = event.origin

      try {
        targetParent.postMessage(
          {
            type: PREVIEW_HANDSHAKE_MESSAGE_TYPES.ACK,
            nonce,
          },
          verifiedParentOrigin
        )
      } catch {
        // Non-fatal ack failure.
      }

      // Immediately sever opener relationship in new-tab mode once handshake completes.
      if (isPopup) {
        try {
          window.opener = null
        } catch {
          // Ignore readonly opener environments.
        }
      }

      setStatus('exchanging')

      void fetch(`${PREVIEW_ORDERS_ROOT}/exchange`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ code }),
      })
        .then(async (res) => {
          if (unmounted) return
          if (!res.ok) {
            const reason = res.status === 403 ? 'forbidden' : 'expired'
            setStatus('expired')
            notifyParentExpired(reason)
            return
          }
          const session = (await res.json()) as StorefrontPreviewSession
          if (
            !session ||
            typeof session.view_id !== 'string' ||
            !PREVIEW_TOKEN_PATTERN.test(session.view_id)
          ) {
            setStatus('expired')
            notifyParentExpired('error')
            return
          }
          setPreviewSessionMetadata(session, {
            nonce,
            parentOrigin: isEmbedded && !isPopup ? verifiedParentOrigin : null,
          })
          const section = canPreviewUnifiedOrders(session.authorized_order_kinds, session.allowed_studio_orders)
            ? 'orders'
            : session.allowed_chat_history === true ? 'chat-history' : 'orders'
          router.replace(`${PREVIEW_ORDERS_ROOT}/${encodeURIComponent(session.view_id)}/${section}`)
        })
        .catch(() => {
          if (unmounted) return
          setStatus('expired')
          notifyParentExpired('error')
        })
    }

    window.addEventListener('message', handleMessage)
    sendReady()
    readyTimer = window.setInterval(sendReady, 250)
    timeoutTimer = window.setTimeout(() => {
      if (!consumedRef.current && !unmounted) {
        stopPolling()
        setStatus('expired')
        notifyParentExpired('expired')
      }
    }, 15_000)

    return () => {
      unmounted = true
      stopPolling()
      window.removeEventListener('message', handleMessage)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowedOriginsKey, router])

  return (
    <main
      data-testid="preview-handshake-shell"
      className="min-h-screen flex items-center justify-center bg-[#FFFFFF] px-4 py-12 text-[#0B0B0B]"
    >
      {status === 'waiting' || status === 'exchanging' ? (
        <div
          data-testid="preview-handshake-loading"
          className="flex flex-col items-center gap-3 text-center"
        >
          <div className="h-7 w-7 rounded-full border-2 border-[#E5E2DC] border-t-[#0B0B0B] animate-spin" />
          <p className="text-sm font-medium text-[#0B0B0B]">
            Opening read-only customer view…
          </p>
        </div>
      ) : status === 'standalone' ? (
        <div
          data-testid="preview-handshake-standalone"
          className="w-full max-w-md rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-6 text-center space-y-2"
        >
          <p className="text-sm font-semibold text-[#0B0B0B]">
            Read-Only Customer View
          </p>
          <p className="text-xs text-[#595959]">
            Please open this customer view from the Customers page.
          </p>
        </div>
      ) : (
        <div
          data-testid="preview-handshake-expired"
          className="w-full max-w-md rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] p-6 text-center space-y-2"
        >
          <p className="text-sm font-semibold text-[#0B0B0B]">
            Preview session expired — please reopen from Customers
          </p>
          <p className="text-xs text-[#595959]">
            Return to the Customers page and select Storefront Customer View again to open a fresh preview.
          </p>
        </div>
      )}
    </main>
  )
}
