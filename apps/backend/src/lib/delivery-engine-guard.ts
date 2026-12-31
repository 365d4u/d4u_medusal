const ORDER_CENTER_CONFIG_KEYS = [
  'ORDER_CENTER_EVENTS_START_AT',
  'ORDER_CENTER_WEBHOOK_URL',
  'ORDER_CENTER_WEBHOOK_SECRET',
  'ORDER_CENTER_AMQP_URL',
  'ORDER_CENTER_AMQP_QUEUE',
] as const

// All five legacy polling jobs under src/jobs/* were retired in Step 1C-2 and
// moved to worker 69 (Graphile Worker). Enforce graphile_worker in production
// for every active delivery channel so events never silently stall.
export function deliveryEngineIssues(env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.NODE_ENV !== 'production') return []
  const issues: string[] = []
  if (env.INVOICE_EMAIL_ENABLED === 'true' && env.INVOICE_EMAIL_DELIVERY_ENGINE !== 'graphile_worker') {
    issues.push('INVOICE_EMAIL_DELIVERY_ENGINE')
  }
  if (env.PAID_NOTIFICATIONS_ENABLED === 'true' && env.PAID_NOTIFICATIONS_DELIVERY_ENGINE !== 'graphile_worker') {
    issues.push('PAID_NOTIFICATIONS_DELIVERY_ENGINE')
  }
  if (env.TRACKING_DELIVERY_ENGINE !== 'graphile_worker') {
    issues.push('TRACKING_DELIVERY_ENGINE')
  }
  if (env.CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE !== 'graphile_worker') {
    issues.push('CUSTOM_ORDER_OUTBOX_DELIVERY_ENGINE')
  }
  const orderCenterExplicit = Boolean(env.ORDER_CENTER_EVENTS_DELIVERY_ENGINE?.trim())
  const orderCenterConfigured = ORDER_CENTER_CONFIG_KEYS.some((key) => Boolean(env[key]?.trim()))
  if (
    (orderCenterExplicit || orderCenterConfigured) &&
    env.ORDER_CENTER_EVENTS_DELIVERY_ENGINE !== 'graphile_worker'
  ) {
    issues.push('ORDER_CENTER_EVENTS_DELIVERY_ENGINE')
  }
  return issues
}
