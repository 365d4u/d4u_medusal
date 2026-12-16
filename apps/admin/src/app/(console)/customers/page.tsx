'use client'

import { PlannedPhasePage } from '@/components/planned-phase-page'

export default function CustomersPhase2Page() {
  return (
    <PlannedPhasePage
      phase="Phase 2"
      titleZh="客户管理"
      titleEn="Customers"
      descriptionZh="客户档案、客户分组与消费历史视图将在第二期迁移。第一期发收款卡已支持直接实时检索 Medusa 客户。"
      descriptionEn="Customer directory, groups, and lifetime order history will migrate in Phase 2."
      nativePath="/customers"
      capabilitiesZh={[
        '全站客户检索、标签分组与历史定制/现货订单聚合视图',
        '客户地址簿核对与高价值客户 CRM 关联',
      ]}
      capabilitiesEn={[
        'Unified customer directory with custom and standard order history',
        'Shipping address audit and VIP customer group tagging',
      ]}
    />
  )
}
