'use client'

import { PlannedPhasePage } from '@/components/planned-phase-page'

export default function StoreSettingsPhase3Page() {
  return (
    <PlannedPhasePage
      phase="Phase 3"
      titleZh="店铺设置与邮件日志"
      titleEn="Store Settings & Email Log"
      descriptionZh="支付通道开关、官网公告条配置与外发邮件投递日志将在第三期迁移。"
      descriptionEn="Payment gateway toggles, storefront settings, and outbound email delivery logs will migrate in Phase 3."
      nativePath="/settings/store-settings"
      capabilitiesZh={[
        'PayPal / Oceanpayment / Apple Pay 通道与限额策略配置',
        '通知邮件发送状态追踪与失败排查',
      ]}
      capabilitiesEn={[
        'PayPal / Oceanpayment / Apple Pay payment gateway configuration',
        'Transactional email delivery logs and failure inspection',
      ]}
    />
  )
}
