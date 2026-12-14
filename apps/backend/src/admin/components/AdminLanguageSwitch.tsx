import { useAdminI18n, type AdminLocale } from '../lib/admin-i18n'

export interface AdminLanguageSwitchProps {
  className?: string
  compact?: boolean
}

const OPTIONS: readonly { value: AdminLocale; label: string }[] = [
  { value: 'en', label: 'EN' },
  { value: 'zhCN', label: '中文' },
]

export function AdminLanguageSwitch({ className = '', compact = false }: AdminLanguageSwitchProps) {
  const { locale, t, setLocale } = useAdminI18n()

  return (
    <div
      role="group"
      aria-label={t('d4u.language.switcherAria')}
      data-testid="admin-language-switch"
      className={`border-ui-border-base bg-ui-bg-subtle inline-flex shrink-0 items-center rounded-md border p-0.5 ${className}`.trim()}
    >
      {OPTIONS.map(option => {
        const active = locale === option.value
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            aria-label={
              option.value === 'en'
                ? t('d4u.language.switchToEn')
                : t('d4u.language.switchToZh')
            }
            data-testid={`admin-lang-${option.value}`}
            onClick={() => void setLocale(option.value)}
            className={`rounded px-2 ${compact ? 'py-0.5 text-[11px]' : 'py-1 text-xs'} font-medium transition-colors ${
              active
                ? 'bg-ui-bg-base text-ui-fg-base shadow-elevation-card-rest'
                : 'text-ui-fg-subtle hover:text-ui-fg-base'
            }`}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
