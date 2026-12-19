import type { ReactNode } from 'react'

export type BadgeVariant = 'neutral' | 'dark' | 'success' | 'warning' | 'danger'

const BADGE_CLASSES: Record<BadgeVariant, string> = {
  neutral: 'bg-[#F6F6F6] text-[#595959] border border-[#E5E5E5]',
  dark: 'bg-[#0B0B0B] text-white border border-[#0B0B0B]',
  success: 'bg-[#F0FDF4] text-[#15803D] border border-[#15803D]/25',
  warning: 'bg-[#FFFBEB] text-[#B45309] border border-[#B45309]/25',
  danger: 'bg-[#FEF2F2] text-[#B91C1C] border border-[#B91C1C]/25',
}

export interface BadgeProps {
  variant?: BadgeVariant
  className?: string
  children: ReactNode
}

export function Badge({
  variant = 'neutral',
  className = '',
  children,
}: BadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium tracking-[0.01em] ${BADGE_CLASSES[variant]} ${className}`}
    >
      {children}
    </span>
  )
}
