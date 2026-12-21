import { startSync } from '../lib/daily-sync/service'

export default async function run() {
  try { await startSync('scheduled') }
  catch { console.error('Could not start daily shipment synchronization') }
}

export const config = { name:'d4u-feishu-daily-shipments', schedule:'*/10 * * * *' }
