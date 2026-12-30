'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  LIVE_CHAT_OPEN_DURATION_MS,
  dispatchLiveChatDocked,
  prefersReducedMotion,
  resolveLiveChatDockOrigin,
  scheduleLiveChatDockClose,
  type LiveChatDockSource,
} from '@/lib/live-chat/dock-motion'

export type LiveChatDrawerMotionState = 'opening' | 'open' | 'closing'

export function useLiveChatDrawerMotion(options: {
  isMobileViewport: boolean
  source: LiveChatDockSource
  onClose: () => void
}) {
  const { isMobileViewport, source, onClose } = options
  const drawerRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  const isMobileRef = useRef(isMobileViewport)
  isMobileRef.current = isMobileViewport

  const isClosingRef = useRef(false)
  const cancelCloseTimersRef = useRef<(() => void) | null>(null)
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [motionState, setMotionState] = useState<LiveChatDrawerMotionState>(() =>
    prefersReducedMotion() ? 'open' : 'opening'
  )
  const [transformOrigin, setTransformOrigin] = useState<string | undefined>(undefined)

  useLayoutEffect(() => {
    if (prefersReducedMotion()) {
      setMotionState('open')
      return
    }

    const resolved = resolveLiveChatDockOrigin({
      drawerElement: drawerRef.current,
      isMobileViewport: isMobileRef.current,
    })
    setTransformOrigin(resolved.transformOrigin)
    setMotionState('opening')

    openTimerRef.current = setTimeout(() => {
      openTimerRef.current = null
      if (!isClosingRef.current) {
        setMotionState('open')
      }
    }, LIVE_CHAT_OPEN_DURATION_MS)

    return () => {
      if (openTimerRef.current !== null) {
        clearTimeout(openTimerRef.current)
        openTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    return () => {
      if (openTimerRef.current !== null) {
        clearTimeout(openTimerRef.current)
        openTimerRef.current = null
      }
      cancelCloseTimersRef.current?.()
      cancelCloseTimersRef.current = null
    }
  }, [])

  const requestClose = useCallback(() => {
    if (isClosingRef.current) return
    isClosingRef.current = true

    if (openTimerRef.current !== null) {
      clearTimeout(openTimerRef.current)
      openTimerRef.current = null
    }

    const reduced = prefersReducedMotion()
    if (reduced) {
      cancelCloseTimersRef.current = scheduleLiveChatDockClose({
        reducedMotion: true,
        onDockImpact: () => {},
        onComplete: () => onCloseRef.current(),
      })
      return
    }

    const resolved = resolveLiveChatDockOrigin({
      drawerElement: drawerRef.current,
      isMobileViewport: isMobileRef.current,
    })
    setTransformOrigin(resolved.transformOrigin)
    setMotionState('closing')

    cancelCloseTimersRef.current = scheduleLiveChatDockClose({
      reducedMotion: false,
      onDockImpact: () => {
        dispatchLiveChatDocked({ target: resolved.target, source })
      },
      onComplete: () => {
        cancelCloseTimersRef.current = null
        onCloseRef.current()
      },
    })
  }, [source])

  const motionClassName =
    motionState === 'closing'
      ? 'd4u-live-chat-dock-close pointer-events-none'
      : motionState === 'opening'
        ? 'd4u-live-chat-dock-open'
        : ''

  return {
    drawerRef,
    motionState,
    transformOrigin,
    motionClassName,
    requestClose,
  }
}
