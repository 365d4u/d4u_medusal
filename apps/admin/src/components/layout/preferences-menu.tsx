'use client'

import * as React from 'react'
import { Check, Monitor, Moon, SlidersHorizontal, Sun } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { useTheme, type AdminTheme } from '@/lib/theme-context'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

export function PreferencesMenu() {
  const { locale, setLocale, t } = useAdminI18n()
  const { theme, setTheme } = useTheme()

  const themeOptions: Array<{
    value: AdminTheme
    label: string
    icon: React.ComponentType<{ className?: string }>
    testId: string
  }> = [
    { value: 'light', label: t('浅色', 'Light'), icon: Sun, testId: 'pref-theme-light' },
    { value: 'dark', label: t('深色', 'Dark'), icon: Moon, testId: 'pref-theme-dark' },
    { value: 'system', label: t('跟随系统', 'System'), icon: Monitor, testId: 'pref-theme-system' },
  ]

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          data-testid="topbar-preferences-menu"
          aria-label={t('系统偏好', 'Preferences')}
          title={t('系统偏好', 'Preferences')}
          className="h-9 w-9 text-muted-foreground hover:text-foreground"
        >
          <SlidersHorizontal className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-48"
        data-testid="topbar-preferences-content"
      >
        <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
          {t('语言', 'Language')}
        </DropdownMenuLabel>
        <DropdownMenuItem
          onClick={() => setLocale('zh-CN')}
          data-testid="pref-lang-zh"
          data-active={locale === 'zh-CN' ? 'true' : 'false'}
          className="justify-between"
        >
          <span>简体中文</span>
          {locale === 'zh-CN' && <Check className="h-3.5 w-3.5 text-foreground" />}
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => setLocale('en')}
          data-testid="pref-lang-en"
          data-active={locale === 'en' ? 'true' : 'false'}
          className="justify-between"
        >
          <span>English</span>
          {locale === 'en' && <Check className="h-3.5 w-3.5 text-foreground" />}
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
          {t('外观', 'Appearance')}
        </DropdownMenuLabel>
        {themeOptions.map(option => {
          const Icon = option.icon
          const active = theme === option.value
          return (
            <DropdownMenuItem
              key={option.value}
              onClick={() => setTheme(option.value)}
              data-testid={option.testId}
              data-active={active ? 'true' : 'false'}
              className="justify-between"
            >
              <span className="flex items-center gap-2">
                <Icon className="h-3.5 w-3.5 text-muted-foreground" />
                <span>{option.label}</span>
              </span>
              {active && <Check className="h-3.5 w-3.5 text-foreground" />}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
