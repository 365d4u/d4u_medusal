import { formatMoney } from '@/lib/format'

export interface MoneyTextProps {
  cents: number | null | undefined
  currencyCode?: string
  className?: string
}

export function MoneyText({
  cents,
  currencyCode = 'usd',
  className = '',
}: MoneyTextProps) {
  return (
    <span className={`tabular-nums ${className}`}>
      {formatMoney(cents, currencyCode)}
    </span>
  )
}
