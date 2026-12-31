import { Pool } from 'pg'
import type { StaffAuditLog } from '../../shared/contracts'
import { registerShutdownHook } from '../../lib/graceful-shutdown'

let writer: Pool | undefined
async function closeAuditQueue() {
  await auditQueue.flush()
  const current = writer
  writer = undefined
  if (current) await current.end().catch(() => {})
}
async function insert(batch: StaffAuditLog[]) {
  if (!writer) {
    writer = new Pool({ connectionString: process.env.DATABASE_URL, max: 1,
      connectionTimeoutMillis: 1500, statement_timeout: 2000, query_timeout: 3000,
      allowExitOnIdle: true }).on('error', () => console.error('staff audit connection failed'))
    registerShutdownHook('staff-iam-audit-queue', closeAuditQueue, { phase: 'resources' })
  }
  await writer.query(`INSERT INTO public.d4u_staff_audit_log
    SELECT * FROM jsonb_populate_recordset(NULL::public.d4u_staff_audit_log,$1::jsonb)
    ON CONFLICT (id) DO NOTHING`, [JSON.stringify(batch)])
}

export class AuditQueue {
  private pending: StaffAuditLog[] = []
  private running?: Promise<void>
  private timer?: NodeJS.Timeout
  private dropped = 0

  constructor(private write = insert, private capacity = 5000) {}

  add(row: StaffAuditLog) {
    if (this.pending.length >= this.capacity) {
      if (++this.dropped === 1) console.error('staff audit queue full')
      return
    }
    this.pending.push(row)
    if (this.pending.length >= 100) void this.flush()
    else if (!this.timer && !this.running)
      this.timer = setTimeout(() => void this.flush(), 250)
  }

  flush() {
    if (this.running) return this.running
    clearTimeout(this.timer)
    this.timer = undefined
    this.running = Promise.resolve().then(async () => {
      while (this.pending.length) {
        const batch = this.pending.splice(0,100)
        for (let attempt = 0; attempt < 3; attempt++) {
          try { await this.write(batch); break }
          catch {
            console.error('staff audit batch failed', { count:batch.length, attempt:attempt+1 })
            if (attempt === 2) this.dropped += batch.length
            else await new Promise(resolve => setTimeout(resolve,100 * (attempt+1)))
          }
        }
      }
      if (this.dropped) console.error('staff audit rows lost', this.dropped)
      this.dropped = 0
    }).finally(() => {
      this.running = undefined
      if (this.pending.length) void this.flush()
    })
    return this.running
  }
}
export const auditQueue = new AuditQueue()
registerShutdownHook('staff-iam-audit-queue', closeAuditQueue, { phase: 'resources' })
