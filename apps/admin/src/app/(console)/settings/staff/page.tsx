'use client'

import { PlannedPhasePage } from '@/components/planned-phase-page'

export default function StaffSettingsPhase3Page() {
  return (
    <PlannedPhasePage
      phase="Phase 3"
      titleZh="员工与权限"
      titleEn="Staff & Permissions"
      descriptionZh="飞书 IAM 身份绑定、页面级权限分配与定制角色（员工/主管/财务/超管）将在第三期迁移。"
      descriptionEn="Feishu IAM identity bindings, page-level grants, and staff role administration will migrate in Phase 3."
      nativePath="/settings/staff-access"
      capabilitiesZh={[
        '飞书 IAM 员工身份审核与账号绑定',
        '细粒度页面权限与定制履约角色授权（防自锁保护）',
      ]}
      capabilitiesEn={[
        'Feishu IAM identity review and Medusa user binding',
        'Fine-grained page and role grants with self-lockout protection',
      ]}
    />
  )
}
