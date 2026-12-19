'use client'

import { validateAccountPassword } from '@/lib/account-api'

interface PasswordRequirementsChecklistProps {
  password: string
}

export function PasswordRequirementsChecklist({
  password,
}: PasswordRequirementsChecklistProps) {
  const check = validateAccountPassword(password)
  const touched = password.length > 0

  const rules = [
    { label: '8–128 characters', met: check.hasLength },
    { label: 'At least one letter', met: check.hasLetter },
    { label: 'At least one number', met: check.hasDigit },
  ]

  return (
    <ul
      aria-label="Password requirements"
      className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 pt-1 text-[11px]"
    >
      {rules.map((rule) => (
        <li
          key={rule.label}
          className={`flex items-center gap-1.5 transition-colors ${
            rule.met
              ? 'text-[#15803D] font-medium'
              : touched
                ? 'text-[#595959]'
                : 'text-[#737373]'
          }`}
        >
          <span
            aria-hidden="true"
            className={`inline-flex h-3.5 w-3.5 items-center justify-center rounded-full text-[9px] shrink-0 ${
              rule.met
                ? 'bg-[#15803D] text-white'
                : 'border border-[#D4D4D4] text-transparent'
            }`}
          >
            ✓
          </span>
          <span>{rule.label}</span>
        </li>
      ))}
    </ul>
  )
}
