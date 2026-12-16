'use client'

import { PlannedPhasePage } from '@/components/planned-phase-page'

export default function ProductsPhase2Page() {
  return (
    <PlannedPhasePage
      phase="Phase 2"
      titleZh="商品与分类"
      titleEn="Products & Categories"
      descriptionZh="商品库、变体、分类与 Item 233 定制商品定价规格将在第二期整体迁移至独立运营台。"
      descriptionEn="Product catalog, variants, categories, and Item 233 custom pricing specs will migrate in Phase 2."
      nativePath="/products"
      capabilitiesZh={[
        '商品列表、快速上下架与变体价格批量编辑',
        '定制商品 Item 233 参考定价区间与定金规则配置',
        'Cloudflare R2 视频与多图素材直传管理',
      ]}
      capabilitiesEn={[
        'Product catalog management, publishing, and variant pricing editor',
        'Item 233 custom quote range and deposit rules management',
        'Cloudflare R2 video and media gallery uploads',
      ]}
    />
  )
}
