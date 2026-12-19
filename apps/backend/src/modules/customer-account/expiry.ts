import type { AccountDatabase } from './database'

// One timer per database and queue. Deadlines are checked in SQL, including
// when local timers run late. The scheduled maintenance job re-arms after restart.
export function expiryScheduler(sweep: (db: AccountDatabase) => Promise<number | null>) {
  const timers = new WeakMap<AccountDatabase,{timer: NodeJS.Timeout; due: number}>()
  function schedule(db: AccountDatabase, delay: number) {
    const due = Date.now()+Math.max(1,delay)
    const pending = timers.get(db)
    if (pending && pending.due <= due) return
    if (pending) clearTimeout(pending.timer)
    const timer = setTimeout(async () => {
      timers.delete(db)
      try {
        const next = await sweep(db)
        if (next != null) schedule(db,next)
      } catch { /* Maintenance also sweeps persisted deadlines. */ }
    },Math.max(1,due-Date.now())).unref()
    timers.set(db,{due,timer})
  }
  return schedule
}
