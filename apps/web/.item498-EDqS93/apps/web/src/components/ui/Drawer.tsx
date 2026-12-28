'use client'

import type { ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'

export type DrawerSide = 'left' | 'right' | 'top' | 'center'

export interface DrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  side?: DrawerSide
  title: string
  description?: string
  hideHeader?: boolean
  className?: string
  children: ReactNode
}

const SIDE_CLASSES: Record<DrawerSide, string> = {
  left: 'fixed inset-y-0 left-0 z-50 flex w-full max-w-[340px] flex-col bg-white shadow-2xl border-r border-[#E8E8E8] d4u-sheet-left-animate',
  right:
    'fixed inset-y-0 right-0 z-50 flex w-full max-w-[400px] flex-col bg-white shadow-2xl border-l border-[#E8E8E8] d4u-sheet-right-animate',
  top: 'fixed inset-x-0 top-0 z-50 flex w-full flex-col bg-white shadow-2xl border-b border-[#E8E8E8] d4u-modal-top-animate',
  center:
    'fixed left-1/2 top-1/2 z-50 flex w-[calc(100vw-2rem)] max-w-3xl -translate-x-1/2 -translate-y-1/2 flex-col bg-white shadow-2xl border border-[#E8E8E8] rounded-2xl overflow-hidden d4u-overlay-animate',
}

/**
 * Accessible Drawer / Sheet / Modal primitive backed by `@radix-ui/react-dialog`.
 * Provides automatic focus trap, Escape key dismissal, scroll locking, and focus return.
 */
export function Drawer({
  open,
  onOpenChange,
  side = 'right',
  title,
  description,
  hideHeader = false,
  className = '',
  children,
}: DrawerProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] d4u-overlay-animate" />
        <Dialog.Content
          aria-describedby={description ? undefined : undefined}
          className={`${SIDE_CLASSES[side]} focus:outline-none ${className}`}
        >
          {hideHeader ? (
            <>
              <Dialog.Title className="sr-only">{title}</Dialog.Title>
              {description ? (
                <Dialog.Description className="sr-only">{description}</Dialog.Description>
              ) : null}
            </>
          ) : (
            <div className="flex items-center justify-between gap-4 border-b border-[#E8E8E8] px-5 py-4">
              <div className="min-w-0">
                <Dialog.Title className="text-sm font-semibold tracking-[0.06em] uppercase text-[#0B0B0B]">
                  {title}
                </Dialog.Title>
                {description ? (
                  <Dialog.Description className="mt-0.5 text-xs text-[#737373]">
                    {description}
                  </Dialog.Description>
                ) : null}
              </div>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label={`Close ${title}`}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full text-[#111111] hover:bg-[#F5F5F5] transition-colors cursor-pointer"
                >
                  <X className="h-4.5 w-4.5" strokeWidth={1.75} />
                </button>
              </Dialog.Close>
            </div>
          )}
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
