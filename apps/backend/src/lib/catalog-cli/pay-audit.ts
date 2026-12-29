import type { MedusaRequest } from '@medusajs/framework/http'
import type { StaffAuditLog } from '../../shared/contracts'
import { database } from '../../modules/payment-shared/security'
import { redactPaymentUrlSecrets } from '../payment-url-redaction'
import { payCliAuditRow } from '../staff-audit'

export interface AuditQueryable {
  query(sql: string, params?: any[]): Promise<unknown>
}

export class PayAuditError extends Error {
  readonly code = 'AUDIT_UNAVAILABLE'
  constructor(message = 'Failed to persist pay CLI audit log.') {
    super(message)
    this.name = 'PayAuditError'
  }
}

export function safePayLog(logger: { warn?: (msg: string) => void } | undefined, message: string) {
  const sanitized = redactPaymentUrlSecrets(message)
  if (logger?.warn) logger.warn(sanitized)
  else console.warn(sanitized)
}

export async function writePayAudit(client: AuditQueryable, row: StaffAuditLog): Promise<void> {
  try {
    await client.query(
      `INSERT INTO public.d4u_staff_audit_log
        SELECT * FROM jsonb_populate_record(NULL::public.d4u_staff_audit_log, $1::jsonb)`,
      [JSON.stringify(row)],
    )
  } catch (error) {
    const reason = error instanceof Error ? redactPaymentUrlSecrets(error.message) : 'unknown_error'
    console.error('[pay-cli-audit] write failed:', reason)
    throw new PayAuditError('Audit log write failed.')
  }
}

export async function persistPayAudit(
  req: MedusaRequest,
  requestId: string,
  start: number,
  options: {
    status_code: number
    outcome: StaffAuditLog['outcome']
    resource_id?: string | null
    action?: string
    summary?: Omit<StaffAuditLog['safe_summary_json'], 'body_keys' | 'query_keys'>
  },
  client?: AuditQueryable,
): Promise<StaffAuditLog> {
  const row = payCliAuditRow(req, requestId, start, options)
  const target = client ?? database(process.env.DATABASE_URL!)
  await writePayAudit(target, row)
  return row
}
