import { iamConfig, iamEnabled } from '../modules/staff-iam/config'
import { syncDirectory } from '../modules/staff-iam/directory'

export default async function run() {
  if (!iamEnabled()) return
  try { await syncDirectory(iamConfig()) }
  catch { console.error('Staff directory sync failed locally') }
}

export const config = { name:'d4u-staff-directory', schedule:'* * * * *' }
