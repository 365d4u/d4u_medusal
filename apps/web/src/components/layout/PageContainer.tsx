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
  children: ReactNode
}

export function PageContainer({
  width = 'default',
  className = '',
  children,
}: PageContainerProps) {
  return (
    <main
      className={`mx-auto w-full ${WIDTH_CLASSES[width]} px-4 sm:px-6 lg:px-8 py-8 sm:py-12 ${className}`}
    >
      {children}
    </main>
  )
}
