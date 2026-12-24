import type { FlowTransitionCapabilities } from '@d4u/contracts'
import type { AdminLocale } from './i18n'

export type { FlowTransitionCapabilities }

export const DEFAULT_TRANSITION_CAPABILITIES: Readonly<FlowTransitionCapabilities> = Object.freeze({
  order_progress_payment_enabled: false,
  custom_order_admin_mutations_enabled: false,
})

export type TransitionDeniedErrorCode =
  | 'PROGRESS_PAYMENT_DISABLED'
  | 'TRANSITION_MANAGED_BY_FLOW'

/**
 * Strictly normalizes backend `transition_capabilities`.
 * Missing objects, missing keys, or any non-boolean-`true` values fail closed to `false`.
 */
export function normalizeTransitionCapabilities(
  raw: unknown
): FlowTransitionCapabilities {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      order_progress_payment_enabled: false,
      custom_order_admin_mutations_enabled: false,
    }
  }
  const obj = raw as Record<string, unknown>
  return {
    order_progress_payment_enabled: obj.order_progress_payment_enabled === true,
    custom_order_admin_mutations_enabled:
      obj.custom_order_admin_mutations_enabled === true,
  }
}

export function isTransitionDeniedErrorCode(
  code: unknown
): code is TransitionDeniedErrorCode {
  return (
    code === 'PROGRESS_PAYMENT_DISABLED' ||
    code === 'TRANSITION_MANAGED_BY_FLOW'
  )
}

export function getTransitionDeniedMessage(
  code: TransitionDeniedErrorCode,
  locale: AdminLocale = 'zh-CN'
): string {
  if (code === 'PROGRESS_PAYMENT_DISABLED') {
    return locale === 'en'
      ? 'Progress link payment collection is currently turned off. Only progress confirmation notices can be sent.'
      : '当前已关闭推进链接收款，仅支持发送纯进度确认通知，请刷新后重试。'
  }
  return locale === 'en'
    ? 'Custom order edits and creation are currently managed in the external order system. Viewing and stage media management remain available here.'
    : '当前暂不支持在此新建或修改定制订单，请前往原订单管理系统处理；查看与阶段素材管理不受影响。'
}

export function areTransitionCapabilitiesEqual(
  a: FlowTransitionCapabilities,
  b: FlowTransitionCapabilities
): boolean {
  return (
    a.order_progress_payment_enabled === b.order_progress_payment_enabled &&
    a.custom_order_admin_mutations_enabled === b.custom_order_admin_mutations_enabled
  )
}
