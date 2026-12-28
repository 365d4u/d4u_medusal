import type { ReactNode } from 'react'

export type AlertVariant = 'info' | 'success' | 'warning' | 'danger'

const ALERT_CLASSES: Record<AlertVariant, string> = {
  info: 'bg-[#F6F6F6] border-[#E5E5E5] text-[#111111]',
  success: 'bg-[#F0FDF4] border-[#15803D]/25 text-[#15803D]',
  warning: 'bg-[#FFFBEB] border-[#B45309]/30 text-[#92400E]',
  danger: 'bg-[#FEF2F2] border-[#B91C1C]/25 text-[#B91C1C]',
}

export interface AlertProps {
  variant?: AlertVariant
  title?: string
  action?: ReactNode
  className?: string
  children: ReactNode
}

export function Alert({
  variant = 'info',
  title,
  action,
  className = '',
  children,
}: AlertProps) {
  const isUrgent = variant === 'danger' || variant === 'warning'

  return (
    <div
      role={isUrgent ? 'alert' : 'status'}
      className={`rounded-xl border p-4 text-xs sm:text-sm ${ALERT_CLASSES[variant]} ${className}`}
    >
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="space-y-1 flex-1 min-w-0">
          {title ? <p className="font-semibold text-[#0B0B0B]">{title}</p> : null}
          <div className="leading-relaxed">{children}</div>
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
    </div>
  )
}
