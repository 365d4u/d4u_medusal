import type { HTMLAttributes, ReactNode } from 'react'

export type CardTone = 'surface' | 'subtle'
export type CardPadding = 'none' | 'sm' | 'md' | 'lg'

const TONE_CLASSES: Record<CardTone, string> = {
  surface: 'bg-white border border-[#E5E5E5]',
  subtle: 'bg-[#F6F6F6] border border-[#E5E5E5]',
}

const PADDING_CLASSES: Record<CardPadding, string> = {
  none: '',
  sm: 'p-4',
  md: 'p-5 sm:p-6',
  lg: 'p-6 sm:p-8 lg:p-10',
}

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  tone?: CardTone
  padding?: CardPadding
  children: ReactNode
}

export function Card({
  tone = 'surface',
  padding = 'md',
  className = '',
  children,
  ...rest
}: CardProps) {
  return (
    <div
      className={`rounded-xl ${TONE_CLASSES[tone]} ${PADDING_CLASSES[padding]} ${className}`}
      {...rest}
    >
      {children}
    </div>
  )
}
