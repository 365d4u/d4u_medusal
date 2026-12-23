'use client'

import * as React from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/utils'

export interface AnchoredPopoverProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  anchorEl: HTMLElement | null
  /** Optional portal container inside a Sheet/Dialog so the popover escapes scroll clipping without leaving Dialog focus scope. */
  portalContainer?: HTMLElement | null
  width?: number
  sideOffset?: number
  className?: string
  'data-testid'?: string
  children: React.ReactNode
}

interface PopoverCoords {
  top: number
  left: number
  placement: 'top' | 'bottom'
  arrowLeft: number
  ready: boolean
}

const VIEWPORT_PADDING = 12
const ARROW_INSET = 18

export function AnchoredPopover({
  open,
  onOpenChange,
  anchorEl,
  portalContainer,
  width = 336,
  sideOffset = 10,
  className,
  'data-testid': dataTestId,
  children,
}: AnchoredPopoverProps) {
  const contentRef = React.useRef<HTMLDivElement | null>(null)
  const [coords, setCoords] = React.useState<PopoverCoords>({
    top: 0,
    left: VIEWPORT_PADDING,
    placement: 'top',
    arrowLeft: 28,
    ready: false,
  })

  const updatePosition = React.useCallback(() => {
    if (!open || !anchorEl || !contentRef.current) return
    if (!anchorEl.isConnected) {
      onOpenChange(false)
      return
    }

    const anchorRect = anchorEl.getBoundingClientRect()
    const contentRect = contentRef.current.getBoundingClientRect()
    const popWidth = contentRect.width || width
    const popHeight = contentRect.height || 180

    const containerRect = portalContainer
      ? portalContainer.getBoundingClientRect()
      : {
          top: 0,
          left: 0,
          right: window.innerWidth,
          bottom: window.innerHeight,
          width: window.innerWidth,
          height: window.innerHeight,
        }

    // Close if anchor scrolled completely outside the container viewport
    if (
      anchorRect.bottom < containerRect.top - 4 ||
      anchorRect.top > containerRect.bottom + 4
    ) {
      onOpenChange(false)
      return
    }

    const relTop = anchorRect.top - containerRect.top
    const relBottom = anchorRect.bottom - containerRect.top
    const relCenterX = anchorRect.left - containerRect.left + anchorRect.width / 2

    const spaceAbove = relTop - VIEWPORT_PADDING
    const spaceBelow = containerRect.height - relBottom - VIEWPORT_PADDING

    const placement: 'top' | 'bottom' =
      spaceAbove >= popHeight + sideOffset || spaceAbove >= spaceBelow ? 'top' : 'bottom'

    const rawTop =
      placement === 'top' ? relTop - popHeight - sideOffset : relBottom + sideOffset
    const maxTop = Math.max(VIEWPORT_PADDING, containerRect.height - popHeight - VIEWPORT_PADDING)
    const clampedTop = Math.max(VIEWPORT_PADDING, Math.min(maxTop, rawTop))

    const rawLeft = relCenterX - popWidth / 2
    const maxLeft = Math.max(VIEWPORT_PADDING, containerRect.width - popWidth - VIEWPORT_PADDING)
    const clampedLeft = Math.max(VIEWPORT_PADDING, Math.min(maxLeft, rawLeft))

    const rawArrowLeft = relCenterX - clampedLeft
    const arrowLeft = Math.max(ARROW_INSET, Math.min(popWidth - ARROW_INSET, rawArrowLeft))

    setCoords({
      top: Math.round(clampedTop),
      left: Math.round(clampedLeft),
      placement,
      arrowLeft: Math.round(arrowLeft),
      ready: true,
    })
  }, [open, anchorEl, portalContainer, width, sideOffset, onOpenChange])

  React.useLayoutEffect(() => {
    if (!open) {
      setCoords(prev => (prev.ready ? { ...prev, ready: false } : prev))
      return
    }
    updatePosition()
    const rafId = window.requestAnimationFrame(updatePosition)
    return () => window.cancelAnimationFrame(rafId)
  }, [open, updatePosition, children])

  React.useEffect(() => {
    if (!open) return

    const handleScrollOrResize = () => updatePosition()
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null
      if (!target) return
      if (contentRef.current?.contains(target)) return
      if (anchorEl?.contains(target)) return
      onOpenChange(false)
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onOpenChange(false)
      }
    }

    window.addEventListener('scroll', handleScrollOrResize, true)
    window.addEventListener('resize', handleScrollOrResize)
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown, true)

    return () => {
      window.removeEventListener('scroll', handleScrollOrResize, true)
      window.removeEventListener('resize', handleScrollOrResize)
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [open, anchorEl, onOpenChange, updatePosition])

  if (!open || !anchorEl || typeof document === 'undefined') {
    return null
  }

  const targetContainer = portalContainer ?? document.body
  const positionClass = portalContainer ? 'absolute' : 'fixed'

  return createPortal(
    <div
      ref={contentRef}
      role="dialog"
      aria-modal="false"
      data-testid={dataTestId}
      data-placement={coords.placement}
      style={{
        top: `${coords.top}px`,
        left: `${coords.left}px`,
        width: `${width}px`,
        maxWidth: 'calc(100vw - 24px)',
        visibility: coords.ready ? 'visible' : 'hidden',
      }}
      className={cn(
        positionClass,
        'pointer-events-auto z-[60] rounded-xl border border-[#0B0B0B]/15 bg-[#FFFFFF] p-3.5 text-foreground shadow-xl dark:border-border dark:bg-popover',
        className
      )}
    >
      {/* Solid directional caret pointing to the trigger button */}
      {coords.placement === 'top' ? (
        <span
          aria-hidden="true"
          style={{ left: `${coords.arrowLeft}px` }}
          className="pointer-events-none absolute -bottom-[6px] h-3 w-3 -translate-x-1/2 rotate-45 border-b border-r border-[#0B0B0B]/15 bg-[#FFFFFF] dark:border-border dark:bg-popover"
        />
      ) : (
        <span
          aria-hidden="true"
          style={{ left: `${coords.arrowLeft}px` }}
          className="pointer-events-none absolute -top-[6px] h-3 w-3 -translate-x-1/2 rotate-45 border-l border-t border-[#0B0B0B]/15 bg-[#FFFFFF] dark:border-border dark:bg-popover"
        />
      )}
      {children}
    </div>,
    targetContainer
  )
}
