'use client'

import { PlannedPhasePage } from '@/components/planned-phase-page'

export default function ReviewsPhase2Page() {
  return (
    <PlannedPhasePage
      phase="Phase 2"
      titleZh="评价与问答"
      titleEn="Reviews & Q&A"
      descriptionZh="全站晒单评价与商品问答审核将在第二期迁移至独立运营台。"
      descriptionEn="Storefront reviews and product Q&A moderation will migrate in Phase 2."
      nativePath="/reviews"
      capabilitiesZh={[
        '店铺评价与商品晒单审核、置顶与回复',
        '商品页客户问答审核与精选展示',
      ]}
      capabilitiesEn={[
        'Store and product review moderation and official replies',
        'Product Q&A approval workflow',
      ]}
    />
  )
}
