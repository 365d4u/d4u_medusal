// The two signed Ocean protocols use different codes for captured authorizations.
const saleCodes = { notification: ['0','2'], query: ['0','3'] }
export function oceanFinality(source: keyof typeof saleCodes, data?: Record<string,unknown> | null) {
  const result = source === 'notification' ? data?.payment_status : data?.payment_results
  const auth = source === 'notification' ? data?.payment_authType : data?.auth_status
  if (source==='notification' && (auth==='1' || auth===1)) return 'pending'
  if (result === '0' || result === 0) return 'declined'
  return (result === '1' || result === 1) && (typeof auth === 'string' || typeof auth === 'number') &&
    saleCodes[source].includes(String(auth)) ? 'captured' : 'pending'
}

// Only for previously verified receipts in database projections.
export const oceanCapturedSql = (payload: string) =>
  `(${payload}->>'payment_status'='1' AND ${payload}->>'payment_authType' IN ('${saleCodes.notification.join("','")}'))`

export const oceanDeclinedSql = (payload: string) =>
  `(${payload}->>'payment_status'='0' AND ${payload}->>'payment_authType' IS DISTINCT FROM '1')`
