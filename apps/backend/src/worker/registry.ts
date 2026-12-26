import type { TaskList } from 'graphile-worker' with { 'resolution-mode': 'import' }
import type { Pool } from 'pg'
import { trackingDispatcher } from '../lib/tracking/dispatcher'
import { workerReaders } from '../lib/tracking/worker-readers'
import { graphileTracking, TRACKING_TASK } from '../lib/tracking/queue'

export function websiteTasks(db: Pool, tracking = trackingDispatcher(db,workerReaders(db))): TaskList {
  const tasks: TaskList = {}
  // An accidentally started legacy instance must not acknowledge tracking jobs.
  if (graphileTracking()) {
    tasks[TRACKING_TASK] = async (payload: unknown,{job})=>{
      const id = (payload as {outbox_event_id?:unknown} | null)?.outbox_event_id
      if (typeof id!=='string' || !id) throw new Error('Invalid tracking job')
      try {
        await tracking.deliverJob(id,job.attempts,job.max_attempts)
      } catch {
        // Graphile persists thrown messages in last_error. Do not forward
        // driver diagnostics, adapter responses, identifiers or credentials.
        throw new Error('Tracking delivery failed')
      }
    }
  }
  return tasks
}
