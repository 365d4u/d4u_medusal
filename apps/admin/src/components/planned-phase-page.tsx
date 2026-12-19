'use client'

import * as React from 'react'
import { ExternalLink, Layers } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

export function PlannedPhasePage({
  phase,
  titleZh,
  titleEn,
  descriptionZh,
  descriptionEn,
  nativePath,
  capabilitiesZh,
  capabilitiesEn,
}: {
  phase: 'Phase 2' | 'Phase 3'
  titleZh: string
  titleEn: string
  descriptionZh: string
  descriptionEn: string
  nativePath: string
  capabilitiesZh: string[]
  capabilitiesEn: string[]
}) {
  const { locale, t } = useAdminI18n()
  const { permissions, publicMedusaAdminUrl } = useStaffSession()
  const nativeUrl = publicMedusaAdminUrl ? `${publicMedusaAdminUrl}${nativePath}` : null
  const items = locale === 'en' ? capabilitiesEn : capabilitiesZh

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="space-y-1">
        <div className="flex items-center gap-2.5">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t(titleZh, titleEn)}
          </h1>
          <Badge variant="secondary">
            {phase === 'Phase 2'
              ? t('第二期迁移', 'Phase 2 Migration')
              : t('第三期迁移', 'Phase 3 Migration')}
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">{t(descriptionZh, descriptionEn)}</p>
      </div>

      <Card className="bg-card">
        <CardHeader>
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Layers className="h-4 w-4 text-muted-foreground" />
            <CardTitle className="text-base">
              {t('独立无头运营台规划范围', 'Planned Headless Console Scope')}
            </CardTitle>
          </div>
          <CardDescription>
            {t(
              '当前第一期已优先交付核心高频闭环（工作台、全部订单、定制四阶段履约、收款卡片 & 建草稿、历史归档只读、财务对账异常）。本模块将在后续阶段无缝接入。',
              'Phase 1 focuses on high-frequency order, custom fulfillment, payment cards, and finance reconciliation workflows. This module will migrate in the next milestone.'
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <ul className="space-y-2 text-sm text-foreground/85 list-disc pl-5">
            {items.map(item => (
              <li key={item}>{item}</li>
            ))}
          </ul>

          {permissions.isSuperAdmin && nativeUrl && (
            <div className="pt-2">
              <Button variant="outline" size="sm" asChild>
                <a href={nativeUrl} target="_blank" rel="noreferrer">
                  <span>{t('超管临时直达原生 Medusa 页面', 'Open Native Medusa Page (Superadmin)')}</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
