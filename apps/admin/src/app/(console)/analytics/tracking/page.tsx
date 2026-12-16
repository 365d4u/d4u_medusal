'use client'

import { PlannedPhasePage } from '@/components/planned-phase-page'

export default function TrackingPhase3Page() {
  return (
    <PlannedPhasePage
      phase="Phase 3"
      titleZh="流量与归因"
      titleEn="Traffic & Attribution"
      descriptionZh="广告归因、转化漏斗、GA4 / Clarity 追踪报表与事件回放将在第三期迁移。"
      descriptionEn="Marketing attribution, conversion funnels, and tracking event dispatch logs will migrate in Phase 3."
      nativePath="/tracking"
      capabilitiesZh={[
        'UTM / 渠道归因概览与转化率看板',
        '服务端事件派发状态排查与补发',
      ]}
      capabilitiesEn={[
        'Channel attribution overview and conversion KPIs',
        'Server-side tracking event dispatch monitoring',
      ]}
    />
  )
}
