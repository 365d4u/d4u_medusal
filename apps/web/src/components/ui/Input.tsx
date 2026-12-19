import type {
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from 'react'

const BASE_FIELD_CLASS =
  'w-full rounded-xl border bg-white px-3.5 py-2.5 text-sm text-[#111111] placeholder:text-[#737373] transition-colors focus:outline-none focus:ring-2 disabled:bg-[#F6F6F6] disabled:text-[#737373] disabled:cursor-not-allowed'

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string
  hint?: string
  error?: string | null
  prefixText?: string
  wrapperClassName?: string
}

export function Input({
  id,
  label,
  hint,
  error,
  prefixText,
  wrapperClassName = '',
  className = '',
  ...rest
}: InputProps) {
  const borderClass = error
    ? 'border-[#B91C1C] focus:border-[#B91C1C] focus:ring-[#B91C1C]/15'
    : 'border-[#D4D4D4] focus:border-[#0B0B0B] focus:ring-[#0B0B0B]/10'

  const prefixPadding = prefixText
    ? prefixText.length > 2
      ? 'pl-12'
      : 'pl-8'
    : ''

  return (
    <div className={wrapperClassName}>
      {label ? (
        <label
          htmlFor={id}
          className="block text-xs font-medium text-[#111111] mb-1.5"
        >
          {label}
        </label>
      ) : null}
      <div className="relative">
        {prefixText ? (
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-medium text-[#595959] tabular-nums">
            {prefixText}
          </span>
        ) : null}
        <input
          id={id}
          aria-invalid={error ? true : undefined}
          className={`${BASE_FIELD_CLASS} ${borderClass} ${prefixPadding} ${className}`}
          {...rest}
        />
      </div>
      {error ? (
        <p className="mt-1 text-xs text-[#B91C1C]">{error}</p>
      ) : hint ? (
        <p className="mt-1 text-xs text-[#595959]">{hint}</p>
      ) : null}
    </div>
  )
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: string
  error?: string | null
  wrapperClassName?: string
  children: ReactNode
}

export function Select({
  id,
  label,
  error,
  wrapperClassName = '',
  className = '',
  children,
  ...rest
}: SelectProps) {
  const borderClass = error
    ? 'border-[#B91C1C] focus:border-[#B91C1C] focus:ring-[#B91C1C]/15'
    : 'border-[#D4D4D4] focus:border-[#0B0B0B] focus:ring-[#0B0B0B]/10'

  return (
    <div className={wrapperClassName}>
      {label ? (
        <label
          htmlFor={id}
          className="block text-xs font-medium text-[#111111] mb-1.5"
        >
          {label}
        </label>
      ) : null}
      <select
        id={id}
        aria-invalid={error ? true : undefined}
        className={`${BASE_FIELD_CLASS} ${borderClass} ${className}`}
        {...rest}
      >
        {children}
      </select>
      {error ? <p className="mt-1 text-xs text-[#B91C1C]">{error}</p> : null}
    </div>
  )
}
