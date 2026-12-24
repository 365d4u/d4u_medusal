import type { MedusaResponse } from '@medusajs/framework/http'
import { CustomizationError } from '../modules/customization/store'
import type { FlowTransitionCapabilities } from '../shared/contracts'

// Read on each request. An invalid explicit override must never open a write path.
export function flowTransitionCapabilities(env = process.env): FlowTransitionCapabilities {
  const fallback = env.FLOW_TRANSITION_READONLY_CUSTOM_ORDERS === 'false'
  const enabled = (value?: string) => value === undefined ? fallback : value === 'true'
  return {
    order_progress_payment_enabled: enabled(env.ORDER_PROGRESS_PAYMENT_ENABLED),
    custom_order_admin_mutations_enabled: enabled(env.CUSTOM_ORDER_ADMIN_MUTATIONS_ENABLED),
  }
}

const messages = {
  TRANSITION_MANAGED_BY_FLOW: '过渡期内该操作由 Flow 管理，请在 Flow 中处理。',
  PROGRESS_PAYMENT_DISABLED: '当前过渡期已关闭推进卡收款，仅支持纯进度通知。',
}
type TransitionCode = keyof typeof messages

// Only server-defined codes reach the audit log. Never capture request or response payloads.
const denials = new WeakMap<object, TransitionCode>()
export const transitionAuditCode = (req: object) => denials.get(req)

export function denyTransition(req: object, res: MedusaResponse, code: TransitionCode) {
  denials.set(req, code)
  return res.status(403).json({code, message: messages[code]})
}

export class FlowTransitionError extends CustomizationError {
  constructor(readonly reason: TransitionCode) {
    super(403, reason, messages[reason])
  }
}

export function isCustomOrderAdminMutationsEnabled() {
  return flowTransitionCapabilities().custom_order_admin_mutations_enabled
}

export function requireCustomOrderAdminMutations() {
  if (!isCustomOrderAdminMutationsEnabled())
    throw new FlowTransitionError('TRANSITION_MANAGED_BY_FLOW')
}

export function requireProgressPayment() {
  if (!flowTransitionCapabilities().order_progress_payment_enabled)
    throw new FlowTransitionError('PROGRESS_PAYMENT_DISABLED')
}
