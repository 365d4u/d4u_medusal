import type {
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
} from 'react'
import { AlertCircle } from 'lucide-react'

const BASE_FIELD_CLASS =
  'w-full rounded-[8px] border bg-white px-3.5 py-2.5 text-base sm:text-sm text-[#111111] placeholder:text-[#737373] transition-colors focus:outline-none disabled:bg-[#F7F6F3] disabled:border-[#E5E2DC] disabled:text-[#737373] disabled:cursor-not-allowed scroll-mt-36 lg:scroll-mt-44'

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
  const errorId = id ? `${id}-error` : undefined
  const borderClass = error
    ? 'border-[1.5px] border-[#B91C1C] bg-[#FEF2F2] focus:border-2 focus:border-[#B91C1C] focus:shadow-[0_0_0_3px_#FEE2E2]'
    : 'border-[#D4D2CC] hover:border-[#8C8A84] focus:border-[1.5px] focus:border-[#0B0B0B] focus:shadow-[0_0_0_3px_#E5E2DC]'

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
          className={`block text-xs font-medium mb-1.5 ${
            error ? 'text-[#991B1B]' : 'text-[#111111]'
          }`}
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
          aria-describedby={
            error && errorId ? errorId : rest['aria-describedby']
          }
          aria-required={rest.required || undefined}
          className={`${BASE_FIELD_CLASS} ${borderClass} ${prefixPadding} ${error ? 'pr-9' : ''} ${className}`}
          {...rest}
        />
        {error ? (
          <AlertCircle
            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 size-4 text-[#B91C1C]"
            strokeWidth={2}
            aria-hidden="true"
          />
        ) : null}
      </div>
      {error ? (
        <p
          id={errorId}
          className="mt-1.5 flex items-start gap-1.5 text-xs font-medium leading-[1.4] text-[#B91C1C]"
        >
          <AlertCircle
            className="size-3.5 shrink-0 mt-[1px] text-[#B91C1C]"
            strokeWidth={2}
            aria-hidden="true"
          />
          <span>{error}</span>
        </p>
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
  const errorId = id ? `${id}-error` : undefined
  const borderClass = error
    ? 'border-[1.5px] border-[#B91C1C] bg-[#FEF2F2] focus:border-2 focus:border-[#B91C1C] focus:shadow-[0_0_0_3px_#FEE2E2]'
    : 'border-[#D4D2CC] hover:border-[#8C8A84] focus:border-[1.5px] focus:border-[#0B0B0B] focus:shadow-[0_0_0_3px_#E5E2DC]'

  return (
    <div className={wrapperClassName}>
      {label ? (
        <label
          htmlFor={id}
          className={`block text-xs font-medium mb-1.5 ${
            error ? 'text-[#991B1B]' : 'text-[#111111]'
          }`}
        >
          {label}
        </label>
      ) : null}
      <select
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={error && errorId ? errorId : rest['aria-describedby']}
        aria-required={rest.required || undefined}
        className={`${BASE_FIELD_CLASS} ${borderClass} ${className}`}
        {...rest}
      >
        {children}
      </select>
      {error ? (
        <p
          id={errorId}
          className="mt-1.5 flex items-start gap-1.5 text-xs font-medium leading-[1.4] text-[#B91C1C]"
        >
          <AlertCircle
            className="size-3.5 shrink-0 mt-[1px] text-[#B91C1C]"
            strokeWidth={2}
            aria-hidden="true"
          />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  )
}
