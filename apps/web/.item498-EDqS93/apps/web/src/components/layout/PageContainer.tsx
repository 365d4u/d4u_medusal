import type { ReactNode } from 'react'

export type ContainerWidth = 'default' | 'narrow' | 'compact'

const WIDTH_CLASSES: Record<ContainerWidth, string> = {
  default: 'max-w-6xl',
  narrow: 'max-w-2xl',
  compact: 'max-w-xl',
}

export interface PageContainerProps {
  width?: ContainerWidth
  className?: string
  /** Marks the entire container with `data-clarity-mask="true"` for sensitive PII/payment views. */
  maskSensitiveContent?: boolean
  children: ReactNode
}

export function PageContainer({
  width = 'default',
  className = '',
  maskSensitiveContent = false,
  children,
}: PageContainerProps) {
  return (
    <main
      {...(maskSensitiveContent ? { 'data-clarity-mask': 'true' } : {})}
      className={`mx-auto w-full ${WIDTH_CLASSES[width]} px-4 sm:px-6 lg:px-8 py-8 sm:py-12 ${className}`}
    >
      {children}
    </main>
  )
}
